import os
import sys
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from main import app
from dashboard_analytics import compute_dashboard_analytics
from security import hash_password, create_access_token
from database import create_user, save_interview, delete_user


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def _make_answer(question, text, overall_score, dims=None, is_intro=False):
    eval_obj = {
        "overallScore": overall_score,
        "isValidIntro": is_intro,
    }
    if dims is not None:
        eval_obj["metrics"] = dims
    return {
        "question": question,
        "answerText": text,
        "isValidIntro": is_intro,
        "evaluation": eval_obj,
    }


def _make_session(
    inv_id,
    user_id="usr_test_1",
    role="Python Developer",
    level="Mid Level",
    score=75,
    date_iso="2026-11-20T10:00:00Z",
    status="Completed",
    duration=15,
    attempt_number=1,
    answers=None,
    metrics=None,
    topics=None,
    is_demo=False,
):
    report = {
        "id": inv_id,
        "userId": user_id,
        "role": role,
        "category": role,
        "level": level,
        "timerMinutes": duration,
        "overallScore": score,
        "status": status,
        "date": date_iso,
        "attemptNumber": attempt_number,
        "isDemo": is_demo,
    }
    if answers is not None:
        report["answers"] = answers
    if metrics is not None:
        report["metrics"] = metrics
    if topics is not None:
        report["topicScores"] = topics
    return {
        "id": inv_id,
        "user_id": user_id,
        "userId": user_id,
        "title": f"{role} Mock",
        "role": role,
        "category": role,
        "level": level,
        "overall_score": score,
        "overallScore": score,
        "created_at": date_iso,
        "date": date_iso,
        "attempt_number": attempt_number,
        "isDemo": is_demo,
        "metrics": metrics or {},
        "report": report,
    }


def test_1_empty_student_history():
    res = compute_dashboard_analytics(
        sessions=[],
        attempts=[],
        user={"id": "usr_empty", "name": "Priya", "role": "Candidate"},
        date_range="all",
    )
    assert res["state"] == "empty"
    assert res["hasFilteredEmpty"] is False
    assert res["summary"]["totalCompleted"] == 0
    assert res["summary"]["averageScore"] is None
    assert res["summary"]["highestScore"] is None
    assert res["summary"]["latestScore"] is None
    assert res["summary"]["trendDelta"] is None
    assert res["summary"]["trendDirection"] == "insufficient_data"
    assert res["trend"] == []
    assert res["rolePerformance"] == []
    assert res["difficultyPerformance"] == []
    assert res["strengths"] == []
    assert res["weaknesses"] == []
    assert res["recommendations"] == []


def test_2_single_completed_interview_no_fabricated_trend():
    ans = [
        _make_answer(
            "Tell me about yourself",
            "I am Priya, MCA student working with Python and FastAPI.",
            78,
            {"correctness": 80, "depth": 74, "clarity": 85, "examples": 72},
            is_intro=True,
        ),
        _make_answer(
            "Explain Python GIL",
            "CPython uses a global interpreter lock so only one thread executes bytecode at once.",
            82,
            {"correctness": 86, "depth": 78, "clarity": 84, "examples": 76},
        ),
    ]
    sess = _make_session(
        "inv_single_1",
        user_id="usr_single",
        role="Python Developer",
        level="Fresher / Entry",
        score=80,
        date_iso="2026-12-01T09:00:00Z",
        answers=ans,
        topics={"Concurrency": 82},
    )
    res = compute_dashboard_analytics(
        sessions=[sess],
        user={"id": "usr_single", "name": "Priya", "role": "Candidate"},
        date_range="all",
    )
    assert res["state"] == "single"
    assert res["summary"]["totalCompleted"] == 1
    assert res["summary"]["averageScore"] == 80
    assert res["summary"]["highestScore"] == 80
    assert res["summary"]["latestScore"] == 80
    assert res["summary"]["trendDelta"] is None
    assert res["summary"]["trendDirection"] == "insufficient_data"
    assert res["summary"]["questionsAnswered"] == 2
    assert len(res["trend"]) == 1
    # Rubric respects separate self-intro scoring
    assert res["rubricBreakdown"]["available"] is True
    assert res["rubricBreakdown"]["selfIntroSeparateCount"] == 1
    assert res["rubricBreakdown"]["selfIntroAverageScore"] == 78.0
    assert res["rubricBreakdown"]["evaluatedAnswerCount"] == 1
    # Cautious difficulty readiness when only 1 attempt exists
    assert res["difficultyPerformance"][0]["completedCount"] == 1
    assert "at least 2" in res["difficultyPerformance"][0]["readinessNote"].lower()


def test_3_multiple_interviews_scores_rubric_roles_difficulties_and_repeats():
    s1 = _make_session(
        "inv_m_1",
        user_id="usr_multi",
        role="Python Developer",
        level="Junior",
        score=60,
        date_iso="2026-11-10T10:00:00Z",
        attempt_number=1,
        answers=[
            _make_answer("Q1", "Answer one about Python", 62, {"correctness": 60, "depth": 58, "clarity": 70, "examples": 52}),
            _make_answer("Q2", "Answer two about SQL", 58, {"correctness": 56, "depth": 54, "clarity": 72, "examples": 50}),
        ],
        topics={"Concurrency": 45, "Data Structures": 79},
    )
    s2 = _make_session(
        "inv_m_2",
        user_id="usr_multi",
        role="Python Developer",
        level="Mid Level",
        score=76,
        date_iso="2026-11-10T15:30:00Z",  # Same date, later time (Attempt 2)
        attempt_number=2,
        answers=[
            _make_answer("Q1", "Improved Python explanation with benchmarks", 76, {"correctness": 82, "depth": 74, "clarity": 84, "examples": 56}),
        ],
        topics={"Concurrency": 48, "Data Structures": 84},
    )
    s3 = _make_session(
        "inv_m_3",
        user_id="usr_multi",
        role="Full Stack Developer",
        level="Senior",
        score=88,
        date_iso="2026-12-03T11:00:00Z",
        attempt_number=1,
        answers=[
            _make_answer("Q1", "Full stack event-driven system with metrics", 88, {"correctness": 90, "depth": 86, "clarity": 88, "examples": 82}),
        ],
        topics={"System Design": 88},
    )

    res = compute_dashboard_analytics(
        sessions=[s3, s1, s2],  # Intentionally unsorted input
        user={"id": "usr_multi", "name": "Rohan"},
        date_range="all",
        now_utc=datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc),
    )

    assert res["state"] == "multi"
    assert res["summary"]["totalCompleted"] == 3
    assert res["summary"]["averageScore"] == round((60 + 76 + 88) / 3, 1)
    assert res["summary"]["highestScore"] == 88
    assert res["summary"]["latestScore"] == 88
    assert res["summary"]["trendDelta"] == 28.0
    assert res["summary"]["trendDirection"] == "improving"
    assert [pt["id"] for pt in res["trend"]] == ["inv_m_1", "inv_m_2", "inv_m_3"]

    # Role aggregation includes only attempted roles
    roles = {r["role"]: r for r in res["rolePerformance"]}
    assert set(roles.keys()) == {"Python Developer", "Full Stack Developer"}
    assert roles["Python Developer"]["completedCount"] == 2
    assert roles["Python Developer"]["bestScore"] == 76
    assert roles["Python Developer"]["latestScore"] == 76

    # Difficulty normalization (Junior -> Fresher / Entry)
    diffs = {d["level"]: d for d in res["difficultyPerformance"]}
    assert set(diffs.keys()) == {"Fresher / Entry", "Mid Level", "Senior"}

    # Repeated Concurrency weakness (< 50% across 2 sessions) generates weakness + recommendation
    weak_names = {w["dimension"] for w in res["weaknesses"]}
    assert "Concurrency" in weak_names
    assert any("Concurrency" in rec["title"] for rec in res["recommendations"])
    # Strong Data Structures (>= 78 across 2 sessions)
    strong_names = {s["dimension"] for s in res["strengths"]}
    assert "Data Structures" in strong_names


def test_4_incomplete_demo_and_invalid_scores_excluded():
    valid = _make_session("inv_ok", user_id="usr_x", score=72, date_iso="2026-12-02T10:00:00Z")
    genuine_zero = _make_session(
        "inv_zero",
        user_id="usr_x",
        score=0,
        date_iso="2026-12-03T10:00:00Z",
        answers=[_make_answer("Q1", "", 0)],
    )
    incomplete = _make_session("inv_inc", user_id="usr_x", score=95, status="Incomplete", date_iso="2026-12-04T10:00:00Z")
    abandoned = _make_session("inv_abn", user_id="usr_x", score=40, status="Abandoned", date_iso="2026-12-04T12:00:00Z")
    demo = _make_session("inv_demo", user_id="usr_x", score=99, is_demo=True, date_iso="2026-12-04T14:00:00Z")
    corrupt_score = _make_session("inv_bad", user_id="usr_x", score="not_a_number", status="Completed", date_iso="2026-12-05T10:00:00Z")
    out_of_range = _make_session("inv_oor", user_id="usr_x", score=150, status="Completed", date_iso="2026-12-05T11:00:00Z")

    res = compute_dashboard_analytics(
        sessions=[valid, genuine_zero, incomplete, abandoned, demo, corrupt_score, out_of_range],
        user={"id": "usr_x", "name": "Mira"},
        date_range="all",
    )

    # Demo, Incomplete, Abandoned excluded from completedCount; valid + genuine_zero + completed-without-score behavior
    assert res["summary"]["incompleteExcludedCount"] == 2
    assert res["summary"]["highestScore"] == 72  # 95 (incomplete), 99 (demo), 150 (invalid) NOT included
    # Only valid (72) and genuine_zero (0) are averaged -> 36.0
    assert res["summary"]["averageScore"] == 36.0
    assert [p["id"] for p in res["trend"]] == ["inv_ok", "inv_zero"]


def test_5_missing_rubric_data_shows_limitation_and_omits_weaknesses():
    sess = _make_session(
        "inv_no_rubric",
        user_id="usr_norub",
        score=74,
        date_iso="2026-12-02T10:00:00Z",
        answers=[{"question": "Q1", "answerText": "Legacy text answer without evaluation object"}],
        metrics={"avgPaceWpm": 140},  # No dimension keys
    )
    res = compute_dashboard_analytics(sessions=[sess], user={"id": "usr_norub", "name": "Sam"})
    assert res["summary"]["totalCompleted"] == 1
    assert res["rubricBreakdown"]["available"] is False
    assert res["rubricBreakdown"]["limitationNote"] is not None
    assert all(d["score"] is None for d in res["rubricBreakdown"]["dimensions"])
    assert res["strengths"] == []
    assert res["weaknesses"] == []


def test_6_date_filtering_and_invalid_dates():
    now = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)
    old_120 = _make_session("inv_old", user_id="usr_dt", score=50, date_iso=(now - timedelta(days=120)).isoformat())
    mid_45 = _make_session("inv_mid", user_id="usr_dt", score=70, date_iso=(now - timedelta(days=45)).isoformat())
    recent_5 = _make_session("inv_new", user_id="usr_dt", score=90, date_iso=(now - timedelta(days=5)).isoformat())
    bad_dt = _make_session("inv_baddt", user_id="usr_dt", score=80, date_iso="not-a-date")

    res_30 = compute_dashboard_analytics(
        sessions=[old_120, mid_45, recent_5, bad_dt],
        user={"id": "usr_dt", "name": "Dev"},
        date_range="30d",
        now_utc=now,
    )
    assert res_30["summary"]["totalAllTimeCompleted"] == 4
    assert res_30["summary"]["totalCompleted"] == 1
    assert res_30["summary"]["averageScore"] == 90.0

    res_90 = compute_dashboard_analytics(
        sessions=[old_120, mid_45, recent_5, bad_dt],
        user={"id": "usr_dt", "name": "Dev"},
        date_range="90d",
        now_utc=now,
    )
    assert res_90["summary"]["totalCompleted"] == 2
    assert res_90["summary"]["averageScore"] == 80.0

    # Filtered empty state when only old interview exists and user selects 30d
    res_filtered_empty = compute_dashboard_analytics(
        sessions=[old_120],
        user={"id": "usr_dt", "name": "Dev"},
        date_range="30d",
        now_utc=now,
    )
    assert res_filtered_empty["state"] == "empty"
    assert res_filtered_empty["hasFilteredEmpty"] is True
    assert res_filtered_empty["summary"]["totalAllTimeCompleted"] == 1

    with pytest.raises(ValueError):
        compute_dashboard_analytics(sessions=[], user={"id": "usr_dt"}, date_range="7d")


def test_7_api_auth_isolation_and_date_filter_endpoint(client):
    # 1. Unauthorized request fails cleanly with 401
    unauth = client.get("/api/dashboard/analytics")
    assert unauth.status_code == 401

    suffix = uuid.uuid4().hex[:8]
    uid_a = f"usr_dash_a_{suffix}"
    uid_b = f"usr_dash_b_{suffix}"

    create_user({
        "id": uid_a,
        "name": "Student Alpha",
        "email": f"alpha_{suffix}@example.com",
        "password_hash": hash_password("AlphaPass#123"),
        "role": "Candidate",
        "verified": 1,
        "target_role": "Python Developer",
        "level": "Mid Level",
    })
    create_user({
        "id": uid_b,
        "name": "Student Beta",
        "email": f"beta_{suffix}@example.com",
        "password_hash": hash_password("BetaPass#123"),
        "role": "Candidate",
        "verified": 1,
        "target_role": "Java Developer",
        "level": "Senior",
    })

    try:
        save_interview(
            _make_session(
                f"inv_a1_{suffix}",
                user_id=uid_a,
                role="Python Developer",
                level="Mid Level",
                score=84,
                date_iso=datetime.now(timezone.utc).isoformat(),
                answers=[_make_answer("Explain decorators", "Decorators wrap callables in Python.", 84, {"correctness": 86, "depth": 80, "clarity": 88, "examples": 78})],
            ),
            enforced_user_id=uid_a,
        )
        save_interview(
            _make_session(
                f"inv_b1_{suffix}",
                user_id=uid_b,
                role="Java Developer",
                level="Senior",
                score=96,
                date_iso=datetime.now(timezone.utc).isoformat(),
                answers=[_make_answer("Explain JVM GC", "G1GC divides heap into regions.", 96, {"correctness": 98, "depth": 95, "clarity": 96, "examples": 92})],
            ),
            enforced_user_id=uid_b,
        )

        token_a = create_access_token({"sub": uid_a, "email": f"alpha_{suffix}@example.com", "role": "Candidate"})
        # Even if caller tries passing ?userId=uid_b, endpoint ignores it and returns strictly Alpha's data
        resp = client.get(
            f"/api/dashboard/analytics?range=30d&userId={uid_b}",
            headers={"Authorization": f"Bearer {token_a}"},
        )
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["success"] is True
        assert payload["user"]["id"] == uid_a
        assert payload["summary"]["totalCompleted"] == 1
        assert payload["summary"]["averageScore"] == 84.0
        assert len(payload["rolePerformance"]) == 1
        assert payload["rolePerformance"][0]["role"] == "Python Developer"
        assert all(inv["id"] != f"inv_b1_{suffix}" for inv in payload["recentInterviews"])

        # Invalid range param rejected cleanly with 400
        bad_range = client.get(
            "/api/dashboard/analytics?range=invalid",
            headers={"Authorization": f"Bearer {token_a}"},
        )
        assert bad_range.status_code == 400
    finally:
        delete_user(uid_a)
        delete_user(uid_b)
