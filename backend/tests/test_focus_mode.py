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
    for required_col in [
        "user_id",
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
