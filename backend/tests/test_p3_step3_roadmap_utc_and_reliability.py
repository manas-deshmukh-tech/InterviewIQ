"""
InterviewIQ P3 Step 3 — Preparation Loop, Python UTC Cleanup & Save Idempotency Tests
Covers:
1. PREP-01: Weak interview topic & rubric pillar mapping to preparation roadmap without fake metrics.
2. AI-02 / PREP-01: Focus topic prioritization and multi-level adaptivePool preparation without duplicates.
3. REL-01B: Timezone-aware UTC timestamps and backward compatibility with naive ISO timestamps.
4. REL-01C: Backend idempotent interview save/retry preventing duplicate interview_attempts & history rows.
"""

import os
import sys
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
import preparation_roadmap as prep_roadmap
import security as sec
from main import app


@pytest.fixture()
def isolated_client(tmp_path, monkeypatch):
    temp_db = str(tmp_path / "p3_step3_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    with TestClient(app) as client:
        yield client


def _register_and_login(client, name="Step3 User", email="step3@example.com"):
    captured = {}

    def fake_send_otp(recipient_email: str, otp: str, user_name: str = ""):
        captured["otp"] = otp
        return True

    with patch("email_service.send_otp_email", side_effect=fake_send_otp):
        reg = client.post(
            "/api/auth/register",
            json={"name": name, "email": email, "password": "Password123!", "consent": True},
        )
    assert reg.status_code == 201, reg.text
    ver = client.post("/api/auth/verify-otp", json={"email": email, "otp": captured["otp"]})
    assert ver.status_code == 200, ver.text
    return ver.json()["user"], {"Authorization": f"Bearer {ver.json()['access_token']}"}


def test_prep01_weak_topics_and_rubric_pillars_drive_real_roadmap():
    # 1. Rubric pillar mapping covers valid pillars cleanly and rejects unknown keys
    depth_map = prep_roadmap.map_rubric_pillar_to_practice("depth", 48)
    assert depth_map is not None
    assert depth_map["practiceModuleIdx"] == 2
    assert depth_map["score"] == 48.0
    assert prep_roadmap.map_rubric_pillar_to_practice("unknown", 50) is None

    # 2. Topic matching maps interview weaknesses to real catalog topics
    user = {"id": "u_prep_p3", "target_role": "Python Developer", "level": "Mid Level"}
    baseline = prep_roadmap.build_preparation_roadmap(user, saved_progress_rows=[], interviews=[])
    assert baseline["summary"]["completionPct"] == 0
    matched = prep_roadmap.map_topic_to_roadmap_topics("Concurrency & GIL", baseline["topics"])
    assert len(matched) >= 1
    assert any("concurrency" in t["title"].lower() or "async" in t["title"].lower() for t in matched)

    # 3. Roadmap integrates topicScores & weak rubric pillars without inventing completed progress
    interviews = [
        {
            "id": "inv_p3_prep_1",
            "role": "Python Developer",
            "overall_score": 66,
            "topicScores": {"Concurrency & GIL": 44, "SQL Indexing": 86},
            "metrics": {"correctness": 78, "depth": 52, "clarity": 80, "examples": 48},
            "weaknesses": [{"topic": "Concurrency & GIL", "averageScore": 44}],
        }
    ]
    personalized = prep_roadmap.build_preparation_roadmap(user, saved_progress_rows=[], interviews=interviews)
    assert personalized["summary"]["completionPct"] == 0
    assert personalized["interviewHistory"]["personalized"] is True
    high_weak = [t for t in personalized["topics"] if t.get("performanceSignal") == "weakness"]
    assert len(high_weak) >= 1
    assert any("44%" in (t.get("improvementReason") or "") for t in high_weak)


def test_rel01_utc_timestamps_aware_and_naive_compatible():
    now = sec.utc_now()
    assert now.tzinfo == timezone.utc

    otp, exp_iso = sec.generate_secure_otp()
    exp_dt = sec.ensure_utc(datetime.fromisoformat(exp_iso))
    assert exp_dt.tzinfo == timezone.utc
    assert sec.verify_otp_timestamp(otp, exp_iso, otp) is True

    # Verify both timezone-aware (+00:00) and legacy naive ISO strings work without TypeError
    aware_future = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    aware_past = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    naive_future = (datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=5)).isoformat()
    naive_past = (datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=5)).isoformat()
    assert sec.verify_otp_timestamp("123456", aware_future, "123456") is True
    assert sec.verify_otp_timestamp("123456", aware_past, "123456") is False
    assert sec.verify_otp_timestamp("123456", naive_future, "123456") is True
    assert sec.verify_otp_timestamp("123456", naive_past, "123456") is False

    # JWT uses valid UTC timestamps cleanly
    token = sec.create_access_token({"sub": "u_utc_1", "role": "Candidate"})
    payload = sec.decode_access_token(token)
    assert payload["sub"] == "u_utc_1"
    assert isinstance(payload["exp"], int)
    assert isinstance(payload["iat"], int)


def test_rel01_save_interview_retry_is_idempotent_and_preserves_ownership(isolated_client):
    user, headers = _register_and_login(isolated_client, "Retry User", "retry@example.com")
    _, other_headers = _register_and_login(isolated_client, "Other User", "other@example.com")

    payload = {
        "id": "inv_retry_idempotent_1",
        "userId": user["id"],
        "role": "Python Developer",
        "category": "Python Developer",
        "level": "Mid Level",
        "overallScore": 74,
        "answers": [
            {
                "questionId": "py_mid_1",
                "question": "Explain Python GIL and multiprocessing.",
                "topic": "Concurrency & GIL",
                "answerText": "GIL serializes bytecode execution per CPython process.",
                "evaluation": {"overallScore": 74},
            }
        ],
    }

    res1 = isolated_client.post("/api/interviews", json=payload, headers=headers)
    assert res1.status_code == 200, res1.text

    # Simulated client retry with same interview ID and refined payload must not duplicate attempt or history
    payload_retry = {**payload, "overallScore": 78}
    res2 = isolated_client.post("/api/interviews", json=payload_retry, headers=headers)
    assert res2.status_code == 200, res2.text

    list_res = isolated_client.get("/api/interviews", headers=headers)
    assert list_res.status_code == 200
    assert len(list_res.json()["interviews"]) == 1
    assert list_res.json()["interviews"][0]["overall_score"] == 78

    attempts = db.get_candidate_attempts_for_role(user_id=user["id"], role="Python Developer")
    assert len(attempts) == 1
    assert attempts[0]["overallScore"] == 78

    history_ids = db.get_user_question_history_ids(user_id=user["id"], role="Python Developer")
    assert history_ids == ["py_mid_1"]

    # Another user must be blocked from overwriting the existing interview ID
    hijack_res = isolated_client.post("/api/interviews", json=payload, headers=other_headers)
    assert hijack_res.status_code == 403


def test_prep01_and_ai02_prepare_focus_topic_and_adaptive_pool(isolated_client):
    _, headers = _register_and_login(isolated_client, "Adaptive Prep", "adaptiveprep@example.com")

    res = isolated_client.post(
        "/api/interviews/questions/prepare",
        headers=headers,
        json={
            "role": "Python Developer",
            "level": "Mid Level",
            "durationMinutes": 15,
            "focusTopic": "Concurrency",
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    selected = body["questions"]
    adaptive_pool = body["adaptivePool"]

    assert len(selected) == 5
    selected_ids = {q["id"] for q in selected}
    pool_ids = {q["id"] for q in adaptive_pool}
    assert selected_ids.isdisjoint(pool_ids)
    # Focus topic question is prioritized in early selection when available
    assert any("concurrency" in f"{q.get('topic', '')} {q.get('question', '')}".lower() for q in selected[:2])
