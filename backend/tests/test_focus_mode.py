"""
InterviewIQ — Strict Interview Focus Mode & Database Event Logging Backend Test Suite

Tests cover:
1. Authentication enforcement across all focus monitoring endpoints.
2. Input validation & privacy enforcement (rejects unexpected/external tracking fields).
3. Authoritative server UTC timestamps, event sequencing, and duration computation.
4. Idempotent clientEventKey handling preventing duplicate records on network retry.
5. Incomplete events (PAGE_HIDDEN with no return) and return completion.
6. Acknowledgement persistence and historical retrieval on interview reports & lists.
7. Cross-user ownership enforcement (403 Forbidden).
8. Independence of focus monitoring counts from interview overallScore.
9. Schema parity between SQLite DDL, MySQL DDL, and SQLite-to-MySQL migration script.
"""

import os
import sys
import time
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
from main import app


@pytest.fixture()
def isolated_sqlite_client(tmp_path, monkeypatch):
    """Uses an isolated temporary SQLite database without touching backend/interviewiq.db."""
    temp_db = str(tmp_path / "focus_mode_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    db.init_db()
    with TestClient(app) as client:
        yield client


def _register_and_login(client, name: str, email: str):
    captured = {}

    def fake_send_otp(recipient_email: str, otp: str, user_name: str = ""):
        captured["otp"] = otp
        return True

    with patch("email_service.send_otp_email", side_effect=fake_send_otp):
        reg_res = client.post(
            "/api/auth/register",
            json={
                "name": name,
                "email": email,
                "password": "Password123!",
                "consent": True,
            },
        )
    assert reg_res.status_code == 201, reg_res.text

    verify_res = client.post("/api/auth/verify-otp", json={"email": email, "otp": captured["otp"]})
    assert verify_res.status_code == 200, verify_res.text
    payload = verify_res.json()
    return payload["user"], {"Authorization": f"Bearer {payload['access_token']}"}


def test_focus_endpoints_require_authentication(isolated_sqlite_client):
    assert isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={"interviewId": "inv_1", "eventType": "PAGE_HIDDEN", "clientEventKey": "k_1"},
    ).status_code == 401
    assert isolated_sqlite_client.put("/api/interviews/focus-events/fev_1/return", json={}).status_code == 401
    assert isolated_sqlite_client.put("/api/interviews/focus-events/fev_1/acknowledge", json={}).status_code == 401
    assert isolated_sqlite_client.get("/api/interviews/inv_1/focus-events").status_code == 401


def test_focus_event_rejects_external_tracking_and_spoofed_fields(isolated_sqlite_client):
    _, headers = _register_and_login(isolated_sqlite_client, "Focus User", "focus1@example.com")

    # Reject external URL / tab metadata / keystrokes / spoofed timestamps
    for forbidden in [
        {"tabUrl": "https://google.com"},
        {"otherTabs": ["Docs"]},
        {"searchQuery": "binary search"},
        {"screenshot": "data:image/png;base64,abc"},
        {"keystrokes": "abc"},
        {"user_id": "other_user"},
        {"event_timestamp": "2020-01-01T00:00:00Z"},
    ]:
        body = {
            "interviewId": "inv_privacy_1",
            "eventType": "PAGE_HIDDEN",
            "clientEventKey": "key_priv_1",
            **forbidden,
        }
        res = isolated_sqlite_client.post("/api/interviews/focus-events", json=body, headers=headers)
        assert res.status_code == 422, f"Expected 422 for {forbidden}, got {res.status_code}"

    # Invalid event type rejected
    bad_type = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={"interviewId": "inv_privacy_1", "eventType": "SCREEN_CAPTURE", "clientEventKey": "key_priv_2"},
        headers=headers,
    )
    assert bad_type.status_code == 422


def test_focus_lifecycle_idempotency_duration_ack_and_history(isolated_sqlite_client):
    user, headers = _register_and_login(isolated_sqlite_client, "Aarav Candidate", "aarav@example.com")
    inv_id = "inv_focus_lifecycle_101"

    # 1. Record PAGE_HIDDEN event
    create_res = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={
            "interviewId": inv_id,
            "eventType": "PAGE_HIDDEN",
            "clientEventKey": "incident_abc_1",
            "attemptNumber": 1,
        },
        headers=headers,
    )
    assert create_res.status_code == 201, create_res.text
    ev1 = create_res.json()["event"]
    assert ev1["user_id"] == user["id"]
    assert ev1["interview_id"] == inv_id
    assert ev1["event_type"] == "PAGE_HIDDEN"
    assert ev1["event_sequence"] == 1
    assert ev1["event_timestamp"].endswith("Z")
    assert ev1["return_timestamp"] is None
    assert ev1["duration_away_sec"] is None
    assert ev1["acknowledged"] is False

    # 2. Retry identical POST with same clientEventKey -> idempotent, no duplicate created
    retry_res = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={
            "interviewId": inv_id,
            "eventType": "PAGE_HIDDEN",
            "clientEventKey": "incident_abc_1",
            "attemptNumber": 1,
        },
        headers=headers,
    )
    assert retry_res.status_code == 201
    assert retry_res.json()["event"]["event_id"] == ev1["event_id"]
    assert retry_res.json()["event"]["event_sequence"] == 1

    # 3. Record return and verify server-computed away duration
    time.sleep(0.05)
    ret_res = isolated_sqlite_client.put(
        f"/api/interviews/focus-events/{ev1['event_id']}/return",
        json={"interviewId": inv_id},
        headers=headers,
    )
    assert ret_res.status_code == 200, ret_res.text
    ret_ev = ret_res.json()["event"]
    assert ret_ev["return_timestamp"] is not None
    assert isinstance(ret_ev["duration_away_sec"], int)
    assert ret_ev["duration_away_sec"] >= 0

    # 4. Acknowledge warning on server
    ack_res = isolated_sqlite_client.put(
        f"/api/interviews/focus-events/{ev1['event_id']}/acknowledge",
        json={"interviewId": inv_id},
        headers=headers,
    )
    assert ack_res.status_code == 200, ack_res.text
    ack_ev = ack_res.json()["event"]
    assert ack_ev["acknowledged"] is True
    assert ack_ev["acknowledged_at"] is not None

    # 5. Record incomplete FULLSCREEN_EXIT (e.g., never acknowledged / no return yet for a 3rd PAGE_HIDDEN)
    fs_res = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={
            "interviewId": inv_id,
            "eventType": "FULLSCREEN_EXIT",
            "clientEventKey": "incident_fs_2",
            "attemptNumber": 1,
        },
        headers=headers,
    )
    assert fs_res.status_code == 201
    ev2 = fs_res.json()["event"]
    assert ev2["event_sequence"] == 2
    assert ev2["event_type"] == "FULLSCREEN_EXIT"

    # Incomplete PAGE_HIDDEN where candidate closes browser without returning
    inc_res = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={
            "interviewId": inv_id,
            "eventType": "PAGE_HIDDEN",
            "clientEventKey": "incident_incomplete_3",
            "attemptNumber": 1,
        },
        headers=headers,
    )
    assert inc_res.status_code == 201
    assert inc_res.json()["event"]["event_sequence"] == 3
    assert inc_res.json()["event"]["return_timestamp"] is None

    # 6. Retrieve full event history
    hist_res = isolated_sqlite_client.get(f"/api/interviews/{inv_id}/focus-events", headers=headers)
    assert hist_res.status_code == 200, hist_res.text
    hist_data = hist_res.json()
    assert len(hist_data["events"]) == 3
    assert [e["event_sequence"] for e in hist_data["events"]] == [1, 2, 3]
    assert hist_data["summary"]["totalFocusEvents"] == 3
    assert hist_data["summary"]["pageHiddenCount"] == 2
    assert hist_data["summary"]["fullscreenExitCount"] == 1
    assert hist_data["summary"]["acknowledgedCount"] == 1
    assert hist_data["summary"]["incompleteCount"] == 2

    # 7. Saving completed interview session attaches focusEvents without altering overallScore
    save_res = isolated_sqlite_client.post(
        "/api/interviews",
        json={
            "id": inv_id,
            "title": "Software Round",
            "category": "Software & Engineering",
            "role": "Backend Engineer",
            "level": "Mid Level",
            "overallScore": 84,
            "answers": [
                {
                    "question": "Explain database indexing.",
                    "answerText": "Indexes use B-trees for fast range and point lookups.",
                    "evaluation": {"overallScore": 84, "metrics": {"correctness": 84, "depth": 84, "clarity": 84, "examples": 84}},
                }
            ],
        },
        headers=headers,
    )
    assert save_res.status_code == 200, save_res.text
    saved_inv = save_res.json()["interview"]
    assert saved_inv["overallScore"] == 84
    assert len(saved_inv["focusEvents"]) == 3
    assert saved_inv["focusSummary"]["totalFocusEvents"] == 3

    # 8. Fetching single interview & interview list reflects persisted DB focus telemetry
    single_res = isolated_sqlite_client.get(f"/api/interviews/{inv_id}", headers=headers)
    assert single_res.status_code == 200
    assert single_res.json()["interview"]["overallScore"] == 84
    assert single_res.json()["interview"]["focusSummary"]["totalFocusEvents"] == 3

    list_res = isolated_sqlite_client.get("/api/interviews", headers=headers)
    assert list_res.status_code == 200
    matched = [i for i in list_res.json()["interviews"] if i["id"] == inv_id]
    assert len(matched) == 1
    assert matched[0]["focusSummary"]["totalFocusEvents"] == 3


def test_cross_user_focus_event_ownership_enforced(isolated_sqlite_client):
    _, headers_a = _register_and_login(isolated_sqlite_client, "Candidate A", "canda@example.com")
    _, headers_b = _register_and_login(isolated_sqlite_client, "Candidate B", "candb@example.com")
    inv_a = "inv_owned_by_a"

    res_a = isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={"interviewId": inv_a, "eventType": "PAGE_HIDDEN", "clientEventKey": "k_a_1"},
        headers=headers_a,
    )
    assert res_a.status_code == 201
    event_a_id = res_a.json()["event"]["event_id"]

    # Candidate B cannot append, return, acknowledge, or read Candidate A's focus events
    assert isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={"interviewId": inv_a, "eventType": "PAGE_HIDDEN", "clientEventKey": "k_b_hijack"},
        headers=headers_b,
    ).status_code == 403

    assert isolated_sqlite_client.put(
        f"/api/interviews/focus-events/{event_a_id}/return",
        json={},
        headers=headers_b,
    ).status_code == 403

    assert isolated_sqlite_client.put(
        f"/api/interviews/focus-events/{event_a_id}/acknowledge",
        json={},
        headers=headers_b,
    ).status_code == 403

    assert isolated_sqlite_client.get(
        f"/api/interviews/{inv_a}/focus-events",
        headers=headers_b,
    ).status_code == 403


def test_schema_parity_between_sqlite_mysql_and_migration_script():
    backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    db_src = open(os.path.join(backend_dir, "database.py"), encoding="utf-8").read()
    mig_src = open(os.path.join(backend_dir, "migrate_to_mysql.py"), encoding="utf-8").read()

    assert "CREATE TABLE IF NOT EXISTS interview_focus_events" in db_src
    assert "CREATE TABLE IF NOT EXISTS interview_focus_events" in mig_src
    assert "CREATE TABLE IF NOT EXISTS demo_sessions" in db_src
    assert "CREATE TABLE IF NOT EXISTS demo_sessions" in mig_src
    for required_col in [
        "user_id",
        "owner_scope_key",
        "session_type",
        "interview_id",
        "event_type",
        "client_event_key",
        "event_timestamp",
        "return_timestamp",
        "duration_away_sec",
        "event_sequence",
        "acknowledged",
        "acknowledged_at",
    ]:
        assert required_col in db_src
        assert required_col in mig_src


def test_demo_session_lifecycle_focus_events_isolation_and_privacy(isolated_sqlite_client):
    # 1. Guest visitor starts Free Demo session without authentication
    start_res = isolated_sqlite_client.post(
        "/api/demo/sessions",
        json={"interviewerId": "vikram", "attemptNumber": 1},
    )
    assert start_res.status_code == 201, start_res.text
    demo_data = start_res.json()
    demo_id = demo_data["demoSessionId"]
    demo_token = demo_data["demoToken"]
    assert demo_id.startswith("demo_")
    assert len(demo_token) >= 24

    demo_headers = {"X-Demo-Session-Token": demo_token}
    wrong_headers = {"X-Demo-Session-Token": "wrong_token_value"}

    # 2. Auth/token verification on all demo focus endpoints
    assert isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "dkey_unauth"},
    ).status_code == 401
    assert isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "dkey_wrong"},
        headers=wrong_headers,
    ).status_code == 403
    assert isolated_sqlite_client.get(f"/api/demo/sessions/{demo_id}/focus-events").status_code == 401
    assert isolated_sqlite_client.get(
        f"/api/demo/sessions/{demo_id}/focus-events", headers=wrong_headers
    ).status_code == 403

    # 3. Reject unexpected / external privacy-violating fields
    bad_res = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "dkey_priv", "tabUrl": "https://other.site"},
        headers=demo_headers,
    )
    assert bad_res.status_code == 422

    # 4. Record PAGE_HIDDEN & retry idempotency
    ev1_res = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "demo_inc_1", "attemptNumber": 1},
        headers=demo_headers,
    )
    assert ev1_res.status_code == 201, ev1_res.text
    ev1 = ev1_res.json()["event"]
    assert ev1["interview_id"] == demo_id
    assert ev1["session_type"] == "demo"
    assert ev1["user_id"] is None
    assert ev1["event_sequence"] == 1

    ev1_retry = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "demo_inc_1", "attemptNumber": 1},
        headers=demo_headers,
    )
    assert ev1_retry.status_code == 201
    assert ev1_retry.json()["event"]["event_id"] == ev1["event_id"]

    # 5. Return & Acknowledge persistence
    time.sleep(0.04)
    ret_res = isolated_sqlite_client.put(
        f"/api/demo/sessions/{demo_id}/focus-events/{ev1['event_id']}/return",
        json={},
        headers=demo_headers,
    )
    assert ret_res.status_code == 200
    assert ret_res.json()["event"]["return_timestamp"] is not None
    assert isinstance(ret_res.json()["event"]["duration_away_sec"], int)

    ack_res = isolated_sqlite_client.put(
        f"/api/demo/sessions/{demo_id}/focus-events/{ev1['event_id']}/acknowledge",
        json={},
        headers=demo_headers,
    )
    assert ack_res.status_code == 200
    assert ack_res.json()["event"]["acknowledged"] is True
    assert ack_res.json()["event"]["acknowledged_at"] is not None

    # 6. Fullscreen exit inside demo
    fs_res = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "FULLSCREEN_EXIT", "clientEventKey": "demo_fs_2"},
        headers=demo_headers,
    )
    assert fs_res.status_code == 201
    assert fs_res.json()["event"]["event_sequence"] == 2

    # 7. Second demo session cannot read or mutate first demo session
    other_demo = isolated_sqlite_client.post("/api/demo/sessions", json={}).json()
    assert isolated_sqlite_client.get(
        f"/api/demo/sessions/{demo_id}/focus-events",
        headers={"X-Demo-Session-Token": other_demo["demoToken"]},
    ).status_code == 403

    # 8. Complete demo session idempotently
    comp1 = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/complete",
        json={"status": "ended_early"},
        headers=demo_headers,
    )
    assert comp1.status_code == 200
    assert comp1.json()["demoSession"]["status"] == "ended_early"
    assert comp1.json()["summary"]["totalFocusEvents"] == 2

    # 8b. Completed demo sessions cannot be reused to record, update, or retrieve events
    assert isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "demo_after_complete"},
        headers=demo_headers,
    ).status_code == 403
    assert isolated_sqlite_client.put(
        f"/api/demo/sessions/{demo_id}/focus-events/{ev1['event_id']}/return",
        json={},
        headers=demo_headers,
    ).status_code == 403
    assert isolated_sqlite_client.put(
        f"/api/demo/sessions/{demo_id}/focus-events/{ev1['event_id']}/acknowledge",
        json={},
        headers=demo_headers,
    ).status_code == 403
    assert isolated_sqlite_client.get(
        f"/api/demo/sessions/{demo_id}/focus-events",
        headers=demo_headers,
    ).status_code == 403

    # 9. Authenticated user running a Free Demo + Regular Interview remains strictly isolated
    _, user_headers = _register_and_login(isolated_sqlite_client, "Demo Auth User", "demoauth@example.com")
    _, other_headers = _register_and_login(isolated_sqlite_client, "Other User", "otherdemo@example.com")
    auth_demo = isolated_sqlite_client.post("/api/demo/sessions", json={}, headers=user_headers).json()
    isolated_sqlite_client.post(
        f"/api/demo/sessions/{auth_demo['demoSessionId']}/focus-events",
        json={"eventType": "PAGE_HIDDEN", "clientEventKey": "auth_demo_1"},
        headers={"X-Demo-Session-Token": auth_demo["demoToken"]},
    )
    # Authenticated user B cannot access User A's demo session even with the demo token
    assert isolated_sqlite_client.get(
        f"/api/demo/sessions/{auth_demo['demoSessionId']}/focus-events",
        headers={"X-Demo-Session-Token": auth_demo["demoToken"], **other_headers},
    ).status_code == 403

    # Regular interview endpoints block demo IDs and never leak demo events
    assert isolated_sqlite_client.get(
        f"/api/interviews/{demo_id}/focus-events", headers=user_headers
    ).status_code == 403
    assert isolated_sqlite_client.post(
        "/api/interviews/focus-events",
        json={"interviewId": demo_id, "eventType": "PAGE_HIDDEN", "clientEventKey": "cross_attempt"},
        headers=user_headers,
    ).status_code == 403

    reg_inv_id = "inv_regular_clean_check"
    isolated_sqlite_client.post(
        "/api/interviews",
        json={"id": reg_inv_id, "title": "Clean Round", "category": "Software", "role": "SWE", "overallScore": 91},
        headers=user_headers,
    )
    reg_focus = isolated_sqlite_client.get(f"/api/interviews/{reg_inv_id}/focus-events", headers=user_headers)
    assert reg_focus.status_code == 200
    assert reg_focus.json()["events"] == []


def test_sqlite_legacy_focus_table_upgrades_cleanly_for_demo_columns(tmp_path, monkeypatch):
    import sqlite3

    legacy_db = str(tmp_path / "legacy_focus_upgrade.db")
    conn = sqlite3.connect(legacy_db)
    conn.execute("""
        CREATE TABLE users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'Candidate'
        )
    """)
    conn.execute(
        "INSERT INTO users (id, name, email, password_hash) VALUES ('u_old', 'Old', 'old@example.com', 'hash')"
    )
    conn.execute("""
        CREATE TABLE interview_focus_events (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            interview_id TEXT NOT NULL,
            attempt_number INTEGER NOT NULL DEFAULT 1,
            event_type TEXT NOT NULL,
            client_event_key TEXT NOT NULL,
            event_timestamp TEXT NOT NULL,
            return_timestamp TEXT,
            duration_away_sec INTEGER,
            event_sequence INTEGER NOT NULL DEFAULT 1,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            acknowledged_at TEXT,
            UNIQUE (user_id, interview_id, client_event_key)
        )
    """)
    conn.execute("""
        INSERT INTO interview_focus_events (
            id, user_id, interview_id, attempt_number, event_type,
            client_event_key, event_timestamp, event_sequence, acknowledged
        ) VALUES ('fev_old_1', 'u_old', 'inv_old_1', 1, 'PAGE_HIDDEN', 'k_old', '2026-12-01T00:00:00Z', 1, 1)
    """)
    conn.commit()
    conn.close()

    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", legacy_db)
    db.init_db()

    # Old regular interview row preserved with session_type='interview'
    old_events = db.get_focus_events_for_interview("inv_old_1", user_id="u_old", session_type="interview")
    assert len(old_events) == 1
    assert old_events[0]["event_id"] == "fev_old_1"

    # Nullable guest demo focus event now inserts cleanly without NOT NULL violation
    demo_ev = db.record_focus_event(
        user_id=None,
        interview_id="demo_after_upgrade",
        event_type="PAGE_HIDDEN",
        client_event_key="demo_up_1",
        session_type="demo",
        owner_scope_key="demo:demo_after_upgrade",
    )
    assert demo_ev["user_id"] is None
    assert demo_ev["session_type"] == "demo"
