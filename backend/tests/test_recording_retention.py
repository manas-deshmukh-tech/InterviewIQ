"""Tests for 48-hour automatic interview recording retention and cleanup."""

from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import sys
import tempfile

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import database as db  # noqa: E402
import main  # noqa: E402
import recording_retention  # noqa: E402
import security as sec  # noqa: E402


def _setup_isolated_env(tmp_dir: Path, monkeypatch):
    recordings_dir = tmp_dir / "recordings"
    recordings_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("INTERVIEWIQ_RECORDINGS_DIR", str(recordings_dir))
    db.init_db()
    return recordings_dir


def _seed_user(user_id: str, email: str):
    conn = db.get_connection()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM users WHERE id = ? OR email = ?", (user_id, email))
        cur.execute(
            """
            INSERT INTO users (id, name, email, password_hash, role, verified, target_role, level, created_at)
            VALUES (?, ?, ?, ?, 'Candidate', 1, 'Backend', 'Mid Level', ?)
            """,
            (user_id, f"User {user_id}", email, "hashed", datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
    finally:
        conn.close()


def _seed_interview_session(interview_id: str, user_id: str):
    conn = db.get_connection()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM interview_sessions WHERE id = ?", (interview_id,))
        cur.execute(
            """
            INSERT INTO interview_sessions (
                id, user_id, title, category, role, level, overall_score, created_at
            ) VALUES (?, ?, 'Backend Round', 'Technical', 'Backend', 'Mid Level', 86, ?)
            """,
            (interview_id, user_id, datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
    finally:
        conn.close()


def _auth_headers(user_id: str, email: str):
    token = sec.create_access_token({"sub": user_id, "email": email, "role": "Candidate"})
    return {"Authorization": f"Bearer {token}"}


def test_recording_downloadable_before_48_hours_and_blocked_after_48_hours(tmp_path, monkeypatch):
    _setup_isolated_env(tmp_path, monkeypatch)
    _seed_user("u1", "u1@example.com")
    _seed_user("u2", "u2@example.com")
    _seed_interview_session("inv_1", "u1")

    client = TestClient(main.app)
    upload_res = client.post(
        "/api/recordings/upload?interview_id=inv_1",
        headers={**_auth_headers("u1", "u1@example.com"), "Content-Type": "audio/webm"},
        content=b"WEBM_AUDIO_BYTES_123",
    )
    assert upload_res.status_code == 200
    rec = upload_res.json()["recording"]
    rec_id = rec["id"]
    assert rec["status"] == "available"

    # 1. Owner can download before 48 hours
    dl_ok = client.get(f"/api/recordings/{rec_id}/download", headers=_auth_headers("u1", "u1@example.com"))
    assert dl_ok.status_code == 200
    assert dl_ok.content == b"WEBM_AUDIO_BYTES_123"

    # 8. Another user cannot download u1's recording
    dl_other = client.get(f"/api/recordings/{rec_id}/download", headers=_auth_headers("u2", "u2@example.com"))
    assert dl_other.status_code == 403

    # Simulate 49 hours passing and run cleanup
    future_now = datetime.now(timezone.utc) + timedelta(hours=49)
    conn = db.get_connection()
    try:
        row_before = recording_retention.get_recording_by_id(conn, rec_id)
        file_path = Path(row_before["storage_path"])
        assert file_path.exists()
    finally:
        conn.close()

    summary = recording_retention.cleanup_expired_recordings(db.get_connection, now=future_now)
    assert summary["expired"] >= 1
    assert summary["errors"] == 0

    # 3. Expired recording file is permanently deleted
    assert not file_path.exists()

    # 4. Database metadata remains with 'expired' status and cleared storage_path
    conn = db.get_connection()
    try:
        row_after = recording_retention.get_recording_by_id(conn, rec_id)
        assert row_after is not None
        assert row_after["status"] == "expired"
        assert row_after["storage_path"] is None
        assert row_after["deleted_at"] is not None
    finally:
        conn.close()

    # 2. Recording is not downloadable after 48 hours
    dl_expired = client.get(f"/api/recordings/{rec_id}/download", headers=_auth_headers("u1", "u1@example.com"))
    assert dl_expired.status_code == 410
    assert "expired" in dl_expired.json()["detail"].lower()

    # 5. Interview report remains accessible after recording deletion
    interviews_res = client.get("/api/interviews", headers=_auth_headers("u1", "u1@example.com"))
    assert interviews_res.status_code == 200
    sessions = interviews_res.json().get("interviews") or interviews_res.json().get("sessions") or []
    assert any(s["id"] == "inv_1" and s["overall_score"] == 86 for s in sessions)

    # 9. Cleanup runs safely multiple times (idempotent)
    summary_again = recording_retention.cleanup_expired_recordings(db.get_connection, now=future_now)
    assert summary_again["expired"] == 0
    assert summary_again["errors"] == 0


def test_cleanup_handles_missing_file_and_deletion_errors_safely(tmp_path, monkeypatch):
    _setup_isolated_env(tmp_path, monkeypatch)
    _seed_user("u3", "u3@example.com")

    conn = db.get_connection()
    try:
        past = datetime.now(timezone.utc) - timedelta(hours=50)
        rec_missing = recording_retention.save_recording_file(
            conn,
            user_id="u3",
            interview_id="inv_missing",
            content_bytes=b"AUDIO_MISSING",
            now=past,
        )
        rec_err = recording_retention.save_recording_file(
            conn,
            user_id="u3",
            interview_id="inv_err",
            content_bytes=b"AUDIO_ERR",
            now=past,
        )
        missing_row = recording_retention.get_recording_by_id(conn, rec_missing["id"])
        err_row = recording_retention.get_recording_by_id(conn, rec_err["id"])
    finally:
        conn.close()

    # Remove one file manually to simulate missing file
    os.remove(missing_row["storage_path"])

    def flaky_remove(path: str):
        if path == err_row["storage_path"]:
            raise OSError("Permission denied")
        os.remove(path)

    summary = recording_retention.cleanup_expired_recordings(
        db.get_connection,
        now=datetime.now(timezone.utc),
        remove_fn=flaky_remove,
    )
    assert summary["missing_files"] == 1
    assert summary["expired"] == 1
    assert summary["errors"] == 1

    conn = db.get_connection()
    try:
        # 6. Missing file safely marked expired
        assert recording_retention.get_recording_by_id(conn, rec_missing["id"])["status"] == "expired"
        # 7. Storage deletion error does NOT mark recording expired
        err_after = recording_retention.get_recording_by_id(conn, rec_err["id"])
        assert err_after["status"] == "available"
        assert err_after["storage_path"] is not None
    finally:
        conn.close()


def test_recording_status_auth_and_upload_validation(tmp_path, monkeypatch):
    _setup_isolated_env(tmp_path, monkeypatch)
    _seed_user("u4", "u4@example.com")
    _seed_user("u5", "u5@example.com")
    client = TestClient(main.app)

    # Unauthenticated requests return 401
    assert client.post("/api/recordings/upload?interview_id=inv_4", content=b"ABC").status_code == 401
    assert client.get("/api/recordings/by-interview/inv_4").status_code == 401
    assert client.get("/api/recordings/rec_fake/download").status_code == 401

    # Empty upload rejected (400)
    empty_res = client.post(
        "/api/recordings/upload?interview_id=inv_4",
        headers={**_auth_headers("u4", "u4@example.com"), "Content-Type": "audio/webm"},
        content=b"",
    )
    assert empty_res.status_code == 400

    # Oversized upload rejected (413)
    monkeypatch.setattr(recording_retention, "MAX_RECORDING_BYTES", 16)
    big_res = client.post(
        "/api/recordings/upload?interview_id=inv_4",
        headers={**_auth_headers("u4", "u4@example.com"), "Content-Type": "audio/webm"},
        content=b"X" * 32,
    )
    assert big_res.status_code == 413
    monkeypatch.setattr(recording_retention, "MAX_RECORDING_BYTES", 50 * 1024 * 1024)

    # Valid upload succeeds
    ok_res = client.post(
        "/api/recordings/upload?interview_id=inv_4",
        headers={**_auth_headers("u4", "u4@example.com"), "Content-Type": "audio/webm"},
        content=b"VALID_AUDIO",
    )
    assert ok_res.status_code == 200
    rec_id = ok_res.json()["recording"]["id"]

    # Owner retrieves available status
    status_ok = client.get("/api/recordings/by-interview/inv_4", headers=_auth_headers("u4", "u4@example.com"))
    assert status_ok.status_code == 200
    assert status_ok.json()["recording"]["id"] == rec_id
    assert status_ok.json()["recording"]["status"] == "available"

    # Another user cannot access u4's recording status
    status_other = client.get("/api/recordings/by-interview/inv_4", headers=_auth_headers("u5", "u5@example.com"))
    assert status_other.status_code == 200
    assert status_other.json()["recording"] is None

    # Unknown interview ID returns recording=None
    status_unknown = client.get("/api/recordings/by-interview/inv_nonexistent", headers=_auth_headers("u4", "u4@example.com"))
    assert status_unknown.status_code == 200
    assert status_unknown.json()["recording"] is None

    # After 49 hours cleanup, status endpoint reports expired
    future_now = datetime.now(timezone.utc) + timedelta(hours=49)
    recording_retention.cleanup_expired_recordings(db.get_connection, now=future_now)
    status_exp = client.get("/api/recordings/by-interview/inv_4", headers=_auth_headers("u4", "u4@example.com"))
    assert status_exp.status_code == 200
    assert status_exp.json()["recording"]["status"] == "expired"
    assert status_exp.json()["recording"]["downloadUrl"] is None
