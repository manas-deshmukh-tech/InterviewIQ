"""
Regression tests for P1 Step 1: Database connection cleanup and transaction safety.
Verifies that UnifiedConnection.__exit__, database repository functions, and
dashboard analytics always close connections and roll back safely on failures.
"""

import pytest
import database
import dashboard_analytics


class _SpyRawConnection:
    """Minimal raw DB-API connection spy for testing UnifiedConnection.__exit__."""

    def __init__(self, fail_commit=False, fail_rollback=False, fail_close=False):
        self.fail_commit = fail_commit
        self.fail_rollback = fail_rollback
        self.fail_close = fail_close
        self.committed = False
        self.commit_attempted = False
        self.rolled_back = False
        self.closed = False

    def cursor(self):
        return _SpyRawCursor()

    def commit(self):
        self.commit_attempted = True
        if self.fail_commit:
            raise RuntimeError("commit failed")
        self.committed = True

    def rollback(self):
        if self.fail_rollback:
            raise RuntimeError("rollback failed")
        self.rolled_back = True

    def close(self):
        if self.fail_close:
            raise RuntimeError("close failed")
        self.closed = True


class _SpyRawCursor:
    def execute(self, *args, **kwargs):
        return None

    def executemany(self, *args, **kwargs):
        return None

    def fetchone(self):
        return None

    def fetchall(self):
        return []


class _TrackedConnection:
    """Wraps a real UnifiedConnection to track commit/rollback/close calls and inject errors."""

    def __init__(self, real_conn, fail_on_execute=False, fail_on_commit=False):
        self._real = real_conn
        self._fail_on_execute = fail_on_execute
        self._fail_on_commit = fail_on_commit
        self.commits = 0
        self.rollbacks = 0
        self.closes = 0

    @property
    def _is_mysql(self):
        return self._real._is_mysql

    def cursor(self):
        real_cursor = self._real.cursor()
        if self._fail_on_execute:
            return _FailingCursor(real_cursor)
        return real_cursor

    def commit(self):
        if self._fail_on_commit:
            raise RuntimeError("simulated commit error")
        self.commits += 1
        return self._real.commit()

    def rollback(self):
        self.rollbacks += 1
        return self._real.rollback()

    def close(self):
        self.closes += 1
        return self._real.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        op_failed = exc_type is not None
        try:
            if exc_type:
                try:
                    self.rollback()
                except Exception:
                    pass
            else:
                self.commit()
        except Exception:
            op_failed = True
            raise
        finally:
            try:
                self.close()
            except Exception:
                if not op_failed:
                    raise


class _FailingCursor:
    def __init__(self, real_cursor):
        self._real = real_cursor

    def execute(self, *args, **kwargs):
        raise RuntimeError("simulated query error")

    def executemany(self, *args, **kwargs):
        raise RuntimeError("simulated query error")

    def fetchone(self):
        return self._real.fetchone()

    def fetchall(self):
        return self._real.fetchall()


# ==================== UnifiedConnection.__exit__ Tests ====================


def test_unified_connection_commits_and_closes_on_success():
    raw = _SpyRawConnection()
    with database.UnifiedConnection(raw, is_mysql=False):
        pass
    assert raw.committed is True
    assert raw.rolled_back is False
    assert raw.closed is True


def test_unified_connection_rolls_back_and_closes_on_query_exception():
    raw = _SpyRawConnection()
    with pytest.raises(ValueError, match="query boom"):
        with database.UnifiedConnection(raw, is_mysql=False):
            raise ValueError("query boom")
    assert raw.committed is False
    assert raw.rolled_back is True
    assert raw.closed is True


def test_unified_connection_closes_when_commit_raises_and_preserves_commit_error():
    raw = _SpyRawConnection(fail_commit=True, fail_close=True)
    with pytest.raises(RuntimeError, match="commit failed"):
        with database.UnifiedConnection(raw, is_mysql=False):
            pass


def test_unified_connection_closes_when_commit_raises():
    raw = _SpyRawConnection(fail_commit=True)
    with pytest.raises(RuntimeError, match="commit failed"):
        with database.UnifiedConnection(raw, is_mysql=False):
            pass
    assert raw.commit_attempted is True
    assert raw.committed is False
    assert raw.rolled_back is True
    assert raw.closed is True


def test_unified_connection_closes_when_commit_and_rollback_raise():
    raw = _SpyRawConnection(fail_commit=True, fail_rollback=True)
    with pytest.raises(RuntimeError, match="commit failed"):
        with database.UnifiedConnection(raw, is_mysql=False):
            pass
    assert raw.commit_attempted is True
    assert raw.closed is True


def test_unified_connection_preserves_original_exception_when_rollback_and_close_fail():
    raw = _SpyRawConnection(fail_rollback=True, fail_close=True)
    with pytest.raises(ValueError, match="original app error"):
        with database.UnifiedConnection(raw, is_mysql=False):
            raise ValueError("original app error")


# ==================== Repository Function Cleanup Tests ====================


def _install_connection_spy(monkeypatch, *, fail_on_execute=False, fail_on_commit=False):
    tracked = []
    orig_get_connection = database.get_connection

    def _spy_get_connection(use_test_db=False):
        real_conn = orig_get_connection(use_test_db=use_test_db)
        wrapped = _TrackedConnection(
            real_conn,
            fail_on_execute=fail_on_execute,
            fail_on_commit=fail_on_commit,
        )
        tracked.append(wrapped)
        return wrapped

    monkeypatch.setattr(database, "get_connection", _spy_get_connection)
    return tracked


def test_read_functions_close_connection_on_success(monkeypatch):
    tracked = _install_connection_spy(monkeypatch)

    database.get_preparation_progress("usr_cand_1")
    database.get_user_question_history_ids("usr_cand_1")
    database.get_candidate_attempts_for_role("usr_cand_1", "Backend Engineer")
    database.demo_session_exists("nonexistent_demo")
    database.get_demo_session_verified("nonexistent_demo", "tok")
    database.check_interview_focus_access("nonexistent_inv", {"id": "usr_cand_1", "role": "Candidate"})
    database.get_focus_event_by_id("nonexistent_fev")
    database.get_focus_events_for_interview("nonexistent_inv")
    database.get_focus_events_grouped_by_interview("usr_cand_1")

    assert len(tracked) == 9
    assert all(c.closes == 1 for c in tracked)


@pytest.mark.parametrize(
    "call",
    [
        lambda: database.record_question_history("usr_1", "inv_1", [{"id": "q1", "question": "Q?"}], "Role"),
        lambda: database.save_interview_attempt("usr_1", "Role", "inv_1", 80, {}, [], []),
        lambda: database.get_preparation_progress("usr_1"),
        lambda: database.get_user_question_history_ids("usr_1"),
        lambda: database.get_candidate_attempts_for_role("usr_1", "Role"),
        lambda: database.get_demo_session_verified("demo_1", "tok"),
        lambda: database.demo_session_exists("demo_1"),
        lambda: database.check_interview_focus_access("inv_1", {"id": "usr_1", "role": "Candidate"}),
        lambda: database.get_focus_event_by_id("fev_1"),
        lambda: database.get_focus_events_for_interview("inv_1"),
        lambda: database.get_focus_events_grouped_by_interview("usr_1"),
        lambda: database.delete_user("usr_nonexistent"),
        lambda: database.init_db(),
        lambda: database.complete_focus_return_event(user_id="usr_1", event_id="fev_1"),
        lambda: database.acknowledge_focus_event(user_id="usr_1", event_id="fev_1"),
    ],
)
def test_database_functions_rollback_and_close_on_query_exception(monkeypatch, call):
    tracked = _install_connection_spy(monkeypatch, fail_on_execute=True)

    with pytest.raises(RuntimeError, match="simulated query error"):
        call()

    assert len(tracked) == 1
    assert tracked[0].closes == 1
    assert tracked[0].rollbacks == 1


def test_write_functions_close_on_commit_exception(monkeypatch):
    tracked = _install_connection_spy(monkeypatch, fail_on_commit=True)

    with pytest.raises(RuntimeError, match="simulated commit error"):
        database.record_question_history(
            "usr_cand_1",
            "inv_commit_err",
            [{"id": "q_commit_1", "question": "Explain indexing."}],
            "Database Architect",
        )

    assert len(tracked) == 1
    assert tracked[0].closes == 1


def test_dashboard_analytics_closes_connection_on_failure(monkeypatch):
    monkeypatch.setattr(dashboard_analytics.db, "list_interviews", lambda **kwargs: [])
    tracked = _install_connection_spy(monkeypatch, fail_on_execute=True)

    with pytest.raises(RuntimeError, match="simulated query error"):
        dashboard_analytics.get_student_dashboard_analytics({"id": "usr_cand_1"})

    assert len(tracked) == 1
    assert tracked[0].closes == 1
    assert tracked[0].rollbacks == 1


def test_record_focus_event_rolls_back_failed_insert_before_duplicate_lookup(monkeypatch):
    orig_get_connection = database.get_connection
    rollback_count = {"n": 0}
    insert_failed = {"done": False}

    class _InsertFailOnceCursor:
        def __init__(self, real_cursor):
            self._real = real_cursor

        def execute(self, sql, params=None):
            if "INSERT INTO interview_focus_events" in sql and not insert_failed["done"]:
                insert_failed["done"] = True
                # Simulate an existing row committed by a concurrent request
                with orig_get_connection() as other_conn:
                    other_conn.cursor().execute(
                        """
                        INSERT INTO interview_focus_events (
                            id, user_id, owner_scope_key, session_type, interview_id, attempt_number, event_type,
                            client_event_key, event_timestamp, return_timestamp,
                            duration_away_sec, event_sequence, acknowledged, acknowledged_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, NULL)
                        """,
                        ("fev_concurrent_dup",) + params[1:],
                    )
                raise RuntimeError("UNIQUE constraint failed")
            return self._real.execute(sql, params) if params is not None else self._real.execute(sql)

        def fetchone(self):
            return self._real.fetchone()

        def fetchall(self):
            return self._real.fetchall()

    class _SpyConn(_TrackedConnection):
        def cursor(self):
            return _InsertFailOnceCursor(self._real.cursor())

        def rollback(self):
            rollback_count["n"] += 1
            return super().rollback()

    tracked = []

    def _spy_get_connection(use_test_db=False):
        c = _SpyConn(orig_get_connection(use_test_db=use_test_db))
        tracked.append(c)
        return c

    monkeypatch.setattr(database, "get_connection", _spy_get_connection)

    key = "dup_key_rollback_test"
    inv_id = "inv_dup_rollback_test"
    try:
        ev = database.record_focus_event(
            user_id="usr_cand_1",
            interview_id=inv_id,
            event_type="PAGE_HIDDEN",
            client_event_key=key,
        )
        assert ev["client_event_key"] == key
        assert rollback_count["n"] == 1
        assert len(tracked) == 1
        assert tracked[0].closes == 1
    finally:
        with orig_get_connection() as cleanup_conn:
            cleanup_conn.cursor().execute(
                "DELETE FROM interview_focus_events WHERE interview_id = ? AND client_event_key = ?",
                (inv_id, key),
            )
