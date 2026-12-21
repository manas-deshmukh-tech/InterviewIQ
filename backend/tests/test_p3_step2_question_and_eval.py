"""
InterviewIQ P3 Step 2 — Question Metadata, Follow-Up Evaluation & Resume Preservation Tests
Covers:
1. BUG-01: Question ID/topic metadata preservation, text-hash deduplication, and topicBreakdown accuracy.
2. BUG-02 + AI-01: Follow-up evaluation context, experienceLevel calibration, and gap-targeted follow-ups.
3. BUG-03: Resume question retention in /api/interviews/questions/prepare and offline extraction in /api/ai/generate-questions.
"""

import os
import sys
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
import question_bank as qb
import ai_service
from main import app
from nlp_analyzer import NLPInterviewAnalyzer


@pytest.fixture()
def isolated_client(tmp_path, monkeypatch):
    temp_db = str(tmp_path / "p3_step2_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    with TestClient(app) as client:
        yield client


def _auth_headers(client, name="P3 User", email="p3step2@example.com"):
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


def test_bug01_preserves_topic_scores_and_deduplicates_by_id_and_hash(isolated_client):
    user, headers = _auth_headers(isolated_client, "Topic Tester", "topics@example.com")

    # Round 1 prepares 5 Python Developer questions
    prep1 = isolated_client.post(
        "/api/interviews/questions/prepare",
        json={"role": "Python Developer", "level": "Mid Level", "durationMinutes": 15},
        headers=headers,
    )
    assert prep1.status_code == 200
    qs1 = prep1.json()["questions"]
    assert len(qs1) == 5

    # Simulate realistic activeInterview payload with nested evaluation.overallScore + per-question topic & questionId
    answers = []
    for idx, q in enumerate(qs1):
        score = 42 if idx < 2 else 88
        answers.append(
            {
                "questionId": q["id"],
                "question": q["question"],
                "topic": q.get("topic") or f"Topic {idx}",
                "category": "Python Developer",
                "level": q.get("level") or "Mid Level",
                "idealKeywords": q.get("idealKeywords") or [],
                "answerText": "Detailed technical response",
                "evaluation": {
                    "overallScore": score,
                    "metrics": {"correctness": score, "depth": score, "clarity": score, "examples": score},
                },
            }
        )

    save_res = isolated_client.post(
        "/api/interviews",
        json={
            "id": "inv_p3_bug01_1",
            "userId": user["id"],
            "role": "Python Developer",
            "category": "Python Developer",
            "level": "Mid Level",
            "overallScore": 70,
            "answers": answers,
        },
        headers=headers,
    )
    assert save_res.status_code == 200, save_res.text
    saved_data = save_res.json()
    saved_inv = saved_data["interview"]

    # Granular topics must NOT collapse into "Python Developer" or score 0
    topic_scores = saved_inv["topicScores"]
    assert "Python Developer" not in topic_scores or len(topic_scores) > 1
    assert any(v == 42 or v == 42.0 for v in topic_scores.values())
    assert any(v == 88 or v == 88.0 for v in topic_scores.values())
    assert len(saved_inv["weaknesses"]) >= 1

    # Round 2 prepare must exclude previously asked bank IDs
    prep2 = isolated_client.post(
        "/api/interviews/questions/prepare",
        json={"role": "Python Developer", "level": "Mid Level", "durationMinutes": 15},
        headers=headers,
    )
    assert prep2.status_code == 200
    assert prep2.json()["deduplication"]["historicalQuestionsExcluded"] >= 5
    qs2_ids = {q["id"] for q in prep2.json()["questions"]}
    qs1_ids = {q["id"] for q in qs1}
    assert qs1_ids.isdisjoint(qs2_ids), f"Repeated IDs found across rounds: {qs1_ids & qs2_ids}"

    # Verify normalized text-hash deduplication catches identical question text under an altered client ID
    first_q = qs2_ids and prep2.json()["questions"][0]
    hashes = db.get_user_question_history_hashes(user_id=user["id"], role="Python Developer")
    assert qb.compute_question_hash(qs1[0]["question"]) in hashes
    dedup_with_hash = qb.select_calibrated_questions(
        role="Python Developer",
        level="Mid Level",
        duration_minutes=5,
        user_history_ids=[],
        user_history_hashes=[qb.compute_question_hash(first_q["question"])],
    )
    assert all(q["question"] != first_q["question"] for q in dedup_with_hash)


def test_bug02_followup_evaluation_experience_calibration_and_offline_followup(isolated_client):
    _, headers = _auth_headers(isolated_client, "Eval Tester", "evalp3@example.com")
    analyzer = NLPInterviewAnalyzer()

    # 1. Experience level calibrates brief depth stricter for Senior than Entry
    brief_valid = "Python uses reference counting plus a cyclic garbage collector to reclaim unreachable memory objects safely."
    res_entry = analyzer.analyze_answer(
        question="How does Python memory management work?",
        answer=brief_valid,
        ideal_keywords=["reference counting", "garbage collection", "memory"],
        experience_level="Fresher / Entry",
    )
    res_senior = analyzer.analyze_answer(
        question="How does Python memory management work?",
        answer=brief_valid,
        ideal_keywords=["reference counting", "garbage collection", "memory"],
        experience_level="Senior",
    )
    assert res_senior["rubric"]["depth"]["score"] <= res_entry["rubric"]["depth"]["score"]
    # Non-follow-up produces targeted adaptiveFollowUpQuestion probing missing STAR/Result or depth
    assert res_entry["adaptiveFollowUpQuestion"]

    # 2. Follow-up evaluation evaluates against follow-up prompt + disables recursive follow-up chaining
    fu_res = isolated_client.post(
        "/api/evaluate",
        headers=headers,
        json={
            "question": "How would you shard Redis caching when write traffic grows 50x?",
            "answer": "I would partition cache keys with consistent hashing across Redis Cluster nodes, monitor hot keys, and set per-key TTL jitter to prevent stampedes.",
            "idealKeywords": ["consistent hashing", "cache", "redis"],
            "candidateRole": "Backend Engineer",
            "experienceLevel": "Senior",
            "isFollowUp": True,
            "parentQuestion": "Explain how you use caching to reduce database load.",
            "parentAnswer": "We added Redis caching in front of PostgreSQL.",
        },
    )
    assert fu_res.status_code == 200
    fu_data = fu_res.json()["data"]
    assert fu_data.get("adaptiveFollowUpQuestion") is None
    assert fu_data["overallScore"] >= 55

    # 3. Online AI prompt receives experience_level and parent context cleanly
    captured_messages = {}

    def fake_create(**kwargs):
        captured_messages["messages"] = kwargs.get("messages", [])
        msg = MagicMock()
        msg.content = (
            '{"overallScore": 84, "isOffTopic": false, "rubric": {'
            '"correctness": {"score": 85, "evaluation": "Accurate", "matchedKeywords": ["consistent hashing"], "missedKeywords": []},'
            '"depth": {"score": 82, "evaluation": "Deep", "wordCount": 25},'
            '"clarity": {"score": 86, "evaluation": "Clear"},'
            '"examples": {"score": 80, "evaluation": "Solid", "starPhasesDetected": ["Action"]}'
            '}, "evidenceDossier": {"extractedQuotes": [], "quantitativeMetrics": [], "starCompletenessPct": 25},'
            '"growthRecommendations": ["Mention eviction policy."], "adaptiveFollowUpQuestion": null}'
        )
        choice = MagicMock()
        choice.message = msg
        resp = MagicMock()
        resp.choices = [choice]
        return resp

    fake_client = MagicMock()
    fake_client.chat.completions.create.side_effect = fake_create
    with patch.object(ai_service, "get_ai_client", return_value=fake_client):
        ai_res = ai_service.evaluate_answer_with_ai(
            question="How would you handle cache invalidation under partition?",
            answer="We use short TTLs with versioned keys and event-driven invalidation.",
            candidate_role="Backend Engineer",
            experience_level="Staff / Architect",
            is_follow_up=True,
            parent_question="Describe your caching layer.",
            parent_answer="Used Redis write-through cache.",
        )
    assert ai_res is not None
    joined_prompt = "\n".join(m["content"] for m in captured_messages["messages"])
    assert "Staff / Architect" in joined_prompt
    assert "Describe your caching layer." in joined_prompt
    assert "Used Redis write-through cache." in joined_prompt


def test_bug03_preserves_resume_questions_and_offline_extraction(isolated_client):
    _, headers = _auth_headers(isolated_client, "Resume Tester", "resumep3@example.com")

    # 1. Offline fallback in /api/ai/generate-questions uses uploaded resumeText instead of static generic prompts
    with patch.object(ai_service, "generate_role_questions_with_ai", return_value=None):
        gen_res = isolated_client.post(
            "/api/ai/generate-questions",
            headers=headers,
            json={
                "role": "Python Developer",
                "level": "Mid Level",
                "resumeText": "Project: Built Realtime Telemetry Router using FastAPI, Redis, and Docker for streaming metrics.",
                "count": 3,
            },
        )
    assert gen_res.status_code == 200
    gen_qs = gen_res.json()["questions"]
    assert len(gen_qs) == 3
    joined = " ".join(q["question"] for q in gen_qs)
    assert "Realtime Telemetry Router" in joined or "FastAPI" in joined

    # 2. /api/interviews/questions/prepare keeps 1-3 resume anchor questions & fills remainder from bank without duplicates
    anchor_qs = gen_qs[:2]
    prep_res = isolated_client.post(
        "/api/interviews/questions/prepare",
        headers=headers,
        json={
            "role": "Python Developer",
            "level": "Mid Level",
            "durationMinutes": 15,
            "questionSource": "resume",
            "resumeSkills": ["FastAPI", "Redis", "Docker"],
            "resumeProjects": ["Realtime Telemetry Router"],
            "resumeQuestions": anchor_qs,
        },
    )
    assert prep_res.status_code == 200
    final_qs = prep_res.json()["questions"]
    assert len(final_qs) == 5
    assert final_qs[0]["question"] == anchor_qs[0]["question"]
    assert final_qs[1]["question"] == anchor_qs[1]["question"]
    assert len({q["question"] for q in final_qs}) == 5


def test_bug03_resume_anchor_limits_consistent_across_durations(isolated_client):
    _, headers = _auth_headers(isolated_client, "Duration Anchor", "anchors5m@example.com")
    three_anchors = [
        {"id": "res_a1", "question": "Explain your Telemetry Router architecture."},
        {"id": "res_a2", "question": "How did you tune Redis eviction policies?"},
        {"id": "res_a3", "question": "Walk through your Docker multi-stage build."},
    ]

    # 5-minute interview (3 total) caps resume anchors at 2 to preserve 1 role-bank slot
    prep5 = isolated_client.post(
        "/api/interviews/questions/prepare",
        headers=headers,
        json={
            "role": "Python Developer",
            "level": "Mid Level",
            "durationMinutes": 5,
            "questionSource": "resume",
            "resumeQuestions": three_anchors,
        },
    )
    assert prep5.status_code == 200
    qs5 = prep5.json()["questions"]
    assert len(qs5) == 3
    assert qs5[0]["question"] == three_anchors[0]["question"]
    assert qs5[1]["question"] == three_anchors[1]["question"]
    assert qs5[2]["question"] != three_anchors[2]["question"]

    # Other durations retain up to 3 resume anchors and exact duration counts
    for mins, expected_count in ((15, 5), (30, 9), (45, 13)):
        prep_res = isolated_client.post(
            "/api/interviews/questions/prepare",
            headers=headers,
            json={
                "role": "Python Developer",
                "level": "Mid Level",
                "durationMinutes": mins,
                "questionSource": "resume",
                "resumeQuestions": three_anchors,
            },
        )
        assert prep_res.status_code == 200
        qs = prep_res.json()["questions"]
        assert len(qs) == expected_count
        assert [q["question"] for q in qs[:3]] == [a["question"] for a in three_anchors]


def test_bug01_select_calibrated_questions_handles_missing_ids_safely(monkeypatch):
    custom_pool = [
        {"question": "No-ID Question One about Python descriptors?", "level": "Mid Level", "topic": "OOP"},
        {"id": None, "question": "No-ID Question Two about event loops?", "level": "Mid Level", "topic": "Async"},
        {"id": "bank_dup_id", "question": "Bank Question Three first variant", "level": "Mid Level", "topic": "Testing"},
        {"id": "bank_dup_id", "question": "Bank Question Three duplicate ID should be skipped", "level": "Mid Level", "topic": "Testing"},
        {"id": "bank_4", "question": "Bank Question Four about profiling", "level": "Mid Level", "topic": "Perf"},
    ]
    monkeypatch.setitem(qb.QUESTION_BANK, "MissingIdTestRole", custom_pool)

    selected = qb.select_calibrated_questions(
        role="MissingIdTestRole",
        level="Mid Level",
        duration_minutes=5,
        user_history_ids=["seen_unused_id"],
    )
    texts = [q["question"] for q in selected]
    assert len(selected) == 3
    assert "No-ID Question One about Python descriptors?" in texts
    assert "No-ID Question Two about event loops?" in texts
    assert "Bank Question Three first variant" in texts
    assert "Bank Question Three duplicate ID should be skipped" not in texts


def test_bug01_topic_breakdown_avoids_followup_double_counting():
    answers = [
        {
            "questionId": "sys_1",
            "question": "Design a distributed rate limiter.",
            "topic": "System Design",
            "isFollowUp": False,
            "evaluation": {"overallScore": 40},
        },
        {
            "questionId": "sys_1",
            "question": "How would you handle clock skew across rate-limiter shards?",
            "parentQuestion": "Design a distributed rate limiter.",
            "topic": "System Design",
            "isFollowUp": True,
            "evaluation": {"overallScore": 80},
        },
        {
            "questionId": "sys_2",
            "question": "Explain consistent hashing.",
            "topic": "System Design",
            "isFollowUp": False,
            "evaluation": {"overallScore": 40},
        },
        {
            "questionId": "solo_fu",
            "question": "Standalone follow-up without parent row.",
            "topic": "Caching",
            "isFollowUp": True,
            "evaluation": {"overallScore": 88},
        },
    ]

    breakdown = qb.evaluate_topic_breakdown(answers)
    sys_topic = breakdown["topics"]["System Design"]
    # Q1 combines (40 + 80)/2 = 60.0 (1 unit), Q2 = 40.0 (1 unit) -> avg = 50.0 (not 53.3)
    assert sys_topic["questionCount"] == 2
    assert sys_topic["averageScore"] == 50.0
    # Standalone follow-up evidence is preserved
    assert breakdown["topics"]["Caching"]["questionCount"] == 1
    assert breakdown["topics"]["Caching"]["averageScore"] == 88.0


def test_followup_suppresses_nested_followup_for_ai_and_offline_paths(isolated_client):
    """
    Ensures follow-up answers never return another adaptiveFollowUpQuestion,
    even if the LLM ignores the prompt instruction and emits one.
    """
    _, headers = _auth_headers(isolated_client, "FollowUp Guard", "fuguard@example.com")

    # 1. Mocked LLM erroneously returns an adaptiveFollowUpQuestion on a follow-up request
    llm_followup_payload = {
        "overallScore": 84,
        "isOffTopic": False,
        "rubric": {
            "correctness": {"score": 86, "evaluation": "Good", "matchedKeywords": ["redis"], "missedKeywords": []},
            "depth": {"score": 82, "evaluation": "Solid", "wordCount": 24},
            "clarity": {"score": 85, "evaluation": "Clear"},
            "examples": {"score": 80, "evaluation": "Relevant", "starPhasesDetected": ["Action"]},
        },
        "evidenceDossier": {"extractedQuotes": [], "quantitativeMetrics": [], "starCompletenessPct": 25},
        "growthRecommendations": ["Mention eviction policy."],
        "adaptiveFollowUpQuestion": "How would you handle cache eviction under burst traffic?",
    }
    mock_ai_res = ai_service.validate_and_sanitize_ai_evaluation(
        parsed=dict(llm_followup_payload),
        text="We use consistent hashing across Redis Cluster nodes.",
        model="qwen2.5:1.5b",
        provider="ollama",
        is_follow_up=True,
    )
    assert mock_ai_res["adaptiveFollowUpQuestion"] is None

    with patch.object(ai_service, "evaluate_answer_with_ai", return_value=dict(llm_followup_payload)):
        api_res = isolated_client.post(
            "/api/evaluate",
            headers=headers,
            json={
                "question": "How would you shard Redis?",
                "answer": "We use consistent hashing across Redis Cluster nodes with TTL jitter.",
                "idealKeywords": ["consistent hashing", "redis"],
                "isFollowUp": True,
                "parentQuestion": "How do you use caching?",
                "parentAnswer": "We added Redis caching.",
            },
        )
    assert api_res.status_code == 200
    assert api_res.json()["data"]["adaptiveFollowUpQuestion"] is None

    # 2. Normal base answer (isFollowUp=False) still preserves adaptiveFollowUpQuestion from AI
    with patch.object(ai_service, "evaluate_answer_with_ai", return_value=dict(llm_followup_payload)):
        base_res = isolated_client.post(
            "/api/evaluate",
            headers=headers,
            json={
                "question": "How do you use caching?",
                "answer": "We added Redis caching in front of PostgreSQL.",
                "idealKeywords": ["redis", "cache"],
                "isFollowUp": False,
            },
        )
    assert base_res.status_code == 200
    assert base_res.json()["data"]["adaptiveFollowUpQuestion"] == llm_followup_payload["adaptiveFollowUpQuestion"]

    # 3. Offline fallback path also suppresses nested follow-up when isFollowUp=True
    with patch.object(ai_service, "evaluate_answer_with_ai", return_value=None):
        offline_res = isolated_client.post(
            "/api/evaluate",
            headers=headers,
            json={
                "question": "How would you shard Redis?",
                "answer": "Consistent hashing across Redis Cluster nodes prevents hot shards and stampedes.",
                "idealKeywords": ["consistent hashing", "redis"],
                "isFollowUp": True,
                "parentQuestion": "How do you use caching?",
            },
        )
    assert offline_res.status_code == 200
    assert offline_res.json()["data"]["adaptiveFollowUpQuestion"] is None


def test_ai_system_prompt_preserves_full_instructions_for_base_and_followup():
    """
    Regression test ensuring conditional follow-up schema line never truncates
    the system prompt for either is_follow_up=False or is_follow_up=True.
    """
    captured_prompts = {}

    def _run_capture(is_follow_up):
        fake_client = MagicMock()

        def _fake_create(**kwargs):
            captured_prompts[is_follow_up] = kwargs["messages"][0]["content"]
            msg = MagicMock()
            msg.content = (
                '{"overallScore": 80, "isOffTopic": false, "rubric": {'
                '"correctness": {"score": 80, "evaluation": "Good", "matchedKeywords": ["redis"], "missedKeywords": []},'
                '"depth": {"score": 80, "evaluation": "Good", "wordCount": 20},'
                '"clarity": {"score": 80, "evaluation": "Good"},'
                '"examples": {"score": 80, "evaluation": "Good", "starPhasesDetected": ["Action"]}'
                '}, "evidenceDossier": {"extractedQuotes": [], "quantitativeMetrics": [], "starCompletenessPct": 25},'
                '"growthRecommendations": ["Tip"], "adaptiveFollowUpQuestion": "Follow-up?"}'
            )
            resp = MagicMock()
            resp.choices = [MagicMock(message=msg)]
            return resp

        fake_client.chat.completions.create.side_effect = _fake_create

        with (
            patch.object(ai_service, "get_ai_config", return_value={"configured": True, "provider": "Ollama", "model": "qwen2.5:1.5b"}),
            patch.object(ai_service, "get_ai_client", return_value=fake_client),
        ):
            return ai_service.evaluate_answer_with_ai(
                question="How does Redis caching work?",
                answer="Redis caches frequently read data in memory with TTL expiration to reduce DB load.",
                ideal_keywords=["redis", "cache", "ttl"],
                candidate_role="Backend Engineer",
                experience_level="Mid Level",
                is_follow_up=is_follow_up,
                parent_question="Explain database performance tuning." if is_follow_up else None,
            )

    res_base = _run_capture(False)
    res_followup = _run_capture(True)

    for flag in (False, True):
        prompt = captured_prompts[flag]
        assert "You are a Senior Principal Interviewer and Technical Evaluator" in prompt
        assert "Anti-Fluff & Contradiction Principles" in prompt
        assert "Score four rubric dimensions (0 to 100)" in prompt
        assert "Output ONLY valid JSON matching this exact schema" in prompt
        assert '"overallScore": <integer 0-100>' in prompt
        assert '"growthRecommendations"' in prompt
        assert prompt.rstrip().endswith("}")

    assert '"adaptiveFollowUpQuestion": "<insightful follow-up question digging deeper into their answer>"' in captured_prompts[False]
    assert '"adaptiveFollowUpQuestion": null' in captured_prompts[True]
    assert "7. This is a FOLLOW-UP question." in captured_prompts[True]
    assert "7. This is a FOLLOW-UP question." not in captured_prompts[False]
    assert res_base["adaptiveFollowUpQuestion"] == "Follow-up?"
    assert res_followup["adaptiveFollowUpQuestion"] is None
