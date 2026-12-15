"""
InterviewIQ — Candidate Presence & Speaker Verification Backend Test Suite

Tests cover:
1. Authentication enforcement across regular & Free Demo verification endpoints.
2. Input validation & strict privacy enforcement (rejects raw frames, audio blobs, embeddings, data URIs).
3. Authoritative server UTC timestamps, event sequencing, confidence, and duration completion.
4. Idempotent clientEventKey handling preventing duplicate records on retries.
5. Cautious review statuses (`pending_review` for mismatch, `inconclusive`, `observed`).
6. Cross-user ownership enforcement (403 Forbidden) and post-completion demo write locking.
7. Strict session isolation between regular interviews and Free Demo sessions.
8. Independence of verification observations from interview overallScore / contentScore.
9. Schema parity across SQLite DDL, MySQL DDL, and migrate_to_mysql.py.
"""

import os
import sys
import time
from pathlib import Path
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
from main import app


@pytest.fixture()
def isolated_sqlite_client(tmp_path, monkeypatch):
    """Uses an isolated temporary SQLite database without touching backend/interviewiq.db."""
    temp_db = str(tmp_path / "candidate_verification_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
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


def test_verification_endpoints_require_authentication(isolated_sqlite_client):
    assert isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={"interviewId": "inv_1", "eventType": "FACE_NOT_DETECTED", "clientEventKey": "vk_1"},
    ).status_code == 401
    assert isolated_sqlite_client.put("/api/interviews/verification-events/vev_1/complete", json={}).status_code == 401
    assert isolated_sqlite_client.get("/api/interviews/inv_1/verification-events").status_code == 401


def test_verification_rejects_raw_media_biometrics_and_unknown_fields(isolated_sqlite_client):
    _, headers = _register_and_login(isolated_sqlite_client, "Verify Privacy", "verpriv1@example.com")

    for forbidden in [
        {"rawFrame": "base64"},
        {"audioBlob": "base64"},
        {"faceEmbedding": [0.1, 0.2]},
        {"landmarks": [[10, 20]]},
        {"screenshot": "data:image/png;base64,abc"},
        {"user_id": "spoofed"},
        {"event_timestamp": "2020-01-01T00:00:00Z"},
    ]:
        body = {
            "interviewId": "inv_ver_priv",
            "eventType": "FACE_NOT_DETECTED",
            "clientEventKey": "vk_priv_bad",
        }
        body.update(forbidden)
        res = isolated_sqlite_client.post("/api/interviews/verification-events", json=body, headers=headers)
        assert res.status_code == 422, f"Expected 422 for {forbidden}, got {res.status_code}: {res.text}"

    for bad_summary in [
        "Snapshot data:image/png;base64,iVBORw0KGgo=",
        "Clip data:audio/webm;base64,GkXf",
        "Stream data:video/mp4;base64,AAAA",
    ]:
        res = isolated_sqlite_client.post(
            "/api/interviews/verification-events",
            json={
                "interviewId": "inv_ver_priv",
                "eventType": "VERIFICATION_INCONCLUSIVE",
                "clientEventKey": "vk_priv_uri",
                "signalSummary": bad_summary,
            },
            headers=headers,
        )
        assert res.status_code == 422

    bad_type = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={
            "interviewId": "inv_ver_priv",
            "eventType": "CHEATING_DETECTED",
            "clientEventKey": "vk_bad_type",
        },
        headers=headers,
    )
    assert bad_type.status_code == 422


def test_regular_interview_verification_lifecycle_idempotency_and_score_independence(isolated_sqlite_client):
    user, headers = _register_and_login(isolated_sqlite_client, "Candidate Ver", "vercand@example.com")
    interview_id = "inv_ver_life_1"

    # Record face absence
    r1 = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={
            "interviewId": interview_id,
            "eventType": "FACE_NOT_DETECTED",
            "clientEventKey": "vk_noface_1",
            "confidence": 0.91,
            "signalSummary": "No face detected for 5s.",
        },
        headers=headers,
    )
    assert r1.status_code == 201
    ev1 = r1.json()["event"]
    assert ev1["event_sequence"] == 1
    assert ev1["review_status"] == "observed"
    assert ev1["session_type"] == "interview"

    # Idempotent retry returns exact existing row
    r1_dup = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={
            "interviewId": interview_id,
            "eventType": "FACE_NOT_DETECTED",
            "clientEventKey": "vk_noface_1",
            "confidence": 0.91,
        },
        headers=headers,
    )
    assert r1_dup.status_code == 201
    assert r1_dup.json()["event"]["id"] == ev1["id"]

    time.sleep(0.05)
    c1 = isolated_sqlite_client.put(
        f"/api/interviews/verification-events/{ev1['id']}/complete",
        json={"confidence": 0.93},
        headers=headers,
    )
    assert c1.status_code == 200
    assert c1.json()["event"]["duration_sec"] >= 0
    assert c1.json()["event"]["confidence"] == 0.93

    # Record potential mismatch -> review_status must be pending_review
    r2 = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={
            "interviewId": interview_id,
            "eventType": "POTENTIAL_SPEAKER_MISMATCH",
            "clientEventKey": "vk_mismatch_1",
            "confidence": 0.81,
            "signalSummary": "Sustained voice energy with minimal visible lip movement.",
        },
        headers=headers,
    )
    assert r2.status_code == 201
    ev2 = r2.json()["event"]
    assert ev2["review_status"] == "pending_review"
    assert ev2["event_sequence"] == 2

    # Record inconclusive -> review_status must be inconclusive
    r3 = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={
            "interviewId": interview_id,
            "eventType": "VERIFICATION_INCONCLUSIVE",
            "clientEventKey": "vk_inc_1",
            "confidence": 0.35,
        },
        headers=headers,
    )
    assert r3.status_code == 201
    assert r3.json()["event"]["review_status"] == "inconclusive"

    # Save completed interview report: score must remain untouched at 84!
    save_res = isolated_sqlite_client.post(
        "/api/interviews",
        json={
            "id": interview_id,
            "userId": user["id"],
            "title": "Technical Round: Backend Engineer",
            "role": "Backend Engineer",
            "overallScore": 84,
            "contentScore": 84,
            "metrics": {"correctness": 86, "depth": 82},
            "answers": [{"question": "Q1", "answerText": "My answer", "evaluation": {"overallScore": 84}}],
        },
        headers=headers,
    )
    assert save_res.status_code in (200, 201), save_res.text

    detail = isolated_sqlite_client.get(f"/api/interviews/{interview_id}", headers=headers)
    assert detail.status_code == 200
    detail_inv = detail.json()["interview"]
    assert detail_inv["overall_score"] == 84
    assert detail_inv["verificationSummary"]["potentialMismatchCount"] == 1
    assert detail_inv["verificationSummary"]["inconclusiveCount"] == 1
    assert detail_inv["verificationSummary"]["associationStatus"] == "Potential Mismatch"

    listing = isolated_sqlite_client.get("/api/interviews", headers=headers)
    assert listing.status_code == 200
    item = next(x for x in listing.json()["interviews"] if x["id"] == interview_id)
    assert len(item["verificationEvents"]) == 3
    assert item["overall_score"] == 84

    # Deleting interview cascades to candidate_verification_events
    del_res = isolated_sqlite_client.delete(f"/api/interviews/{interview_id}", headers=headers)
    assert del_res.status_code == 200
    after = isolated_sqlite_client.get(f"/api/interviews/{interview_id}/verification-events", headers=headers)
    assert after.status_code == 200
    assert after.json()["events"] == []


def test_cross_user_ownership_enforcement(isolated_sqlite_client):
    _, headers_a = _register_and_login(isolated_sqlite_client, "Alice", "alice_ver@example.com")
    _, headers_b = _register_and_login(isolated_sqlite_client, "Bob", "bob_ver@example.com")

    interview_id = "inv_ver_owned_a"
    isolated_sqlite_client.post(
        "/api/interviews",
        json={"id": interview_id, "title": "Owned Round", "role": "SWE", "overallScore": 77},
        headers=headers_a,
    )

    r_create = isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={"interviewId": interview_id, "eventType": "FACE_NOT_DETECTED", "clientEventKey": "vk_own_1"},
        headers=headers_a,
    )
    assert r_create.status_code == 201
    ev_id = r_create.json()["event"]["id"]

    # Bob cannot post, complete, or read Alice's verification events
    assert isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={"interviewId": interview_id, "eventType": "PROLONGED_SILENCE", "clientEventKey": "vk_bob_hack"},
        headers=headers_b,
    ).status_code == 403
    assert isolated_sqlite_client.put(
        f"/api/interviews/verification-events/{ev_id}/complete",
        json={},
        headers=headers_b,
    ).status_code == 403
    assert isolated_sqlite_client.get(
        f"/api/interviews/{interview_id}/verification-events",
        headers=headers_b,
    ).status_code == 403


def test_demo_verification_session_lifecycle_isolation_and_completion_lock(isolated_sqlite_client):
    _, user_headers = _register_and_login(isolated_sqlite_client, "Regular User", "reg_iso@example.com")

    # Create Free Demo session
    create_demo = isolated_sqlite_client.post("/api/demo/sessions", json={"interviewerId": "vikram", "attemptNumber": 1})
    assert create_demo.status_code == 201
    demo_id = create_demo.json()["demoSessionId"]
    demo_token = create_demo.json()["demoToken"]
    demo_headers = {"X-Demo-Session-Token": demo_token}

    # Missing/invalid token rejected
    assert isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/verification-events",
        json={"eventType": "VOICE_ACTIVITY_DETECTED", "clientEventKey": "dvk_notoken"},
    ).status_code in (401, 403)
    assert isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/verification-events",
        json={"eventType": "VOICE_ACTIVITY_DETECTED", "clientEventKey": "dvk_badtoken"},
        headers={"X-Demo-Session-Token": "wrong_token"},
    ).status_code in (401, 403)

    # Regular endpoints must reject demo_* IDs
    assert isolated_sqlite_client.post(
        "/api/interviews/verification-events",
        json={"interviewId": demo_id, "eventType": "FACE_NOT_DETECTED", "clientEventKey": "cross_1"},
        headers=user_headers,
    ).status_code == 403
    assert isolated_sqlite_client.get(
        f"/api/interviews/{demo_id}/verification-events",
        headers=user_headers,
    ).status_code == 403

    # Record & complete verification events on active demo session
    r_voice = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/verification-events",
        json={
            "interviewId": demo_id,
            "eventType": "VOICE_ACTIVITY_DETECTED",
            "clientEventKey": "dvk_voice_1",
            "confidence": 0.88,
            "signalSummary": "Speech activity recorded during demo response.",
        },
        headers=demo_headers,
    )
    assert r_voice.status_code == 201
    ev_voice = r_voice.json()["event"]
    assert ev_voice["session_type"] == "demo"

    c_voice = isolated_sqlite_client.put(
        f"/api/demo/sessions/{demo_id}/verification-events/{ev_voice['id']}/complete",
        json={"confidence": 0.9},
        headers=demo_headers,
    )
    assert c_voice.status_code == 200

    # Complete demo session -> returns verificationEvents & verificationSummary
    done = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/complete",
        json={"status": "completed"},
        headers=demo_headers,
    )
    assert done.status_code == 200
    done_data = done.json()
    assert len(done_data["verificationEvents"]) == 1
    assert done_data["verificationSummary"]["voiceActivityCount"] == 1
    assert done_data["verificationSummary"]["associationStatus"] == "Consistent"

    # Subsequent writes to completed demo session blocked
    after_done = isolated_sqlite_client.post(
        f"/api/demo/sessions/{demo_id}/verification-events",
        json={"eventType": "PROLONGED_SILENCE", "clientEventKey": "dvk_late"},
        headers=demo_headers,
    )
    assert after_done.status_code == 403


def test_schema_parity_across_sqlite_mysql_and_migration_script():
    root = Path(__file__).resolve().parents[1]
    db_py = (root / "database.py").read_text(encoding="utf-8")
    mig_py = (root / "migrate_to_mysql.py").read_text(encoding="utf-8")

    required_cols = [
        "candidate_verification_events",
        "owner_scope_key",
        "session_type",
        "client_event_key",
        "event_type",
        "confidence",
        "duration_sec",
        "signal_summary",
        "review_status",
        "event_sequence",
    ]
    for token in required_cols:
        assert db_py.count(token) >= 2, f"Expected {token} in both SQLite and MySQL blocks of database.py"
        assert token in mig_py, f"Expected {token} in migrate_to_mysql.py"
