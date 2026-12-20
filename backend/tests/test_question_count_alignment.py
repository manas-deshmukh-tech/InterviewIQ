"""Regression tests for P1 Step 4: question count preview, duration validation, and pool alignment."""

import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import question_bank as qb


def test_duration_question_count_valid_boundary_and_invalid_inputs():
    cases = [
        (-5, 5),
        (0, 5),
        (1, 3),
        (5, 3),
        (7, 3),
        (8, 5),
        (15, 5),
        (20, 5),
        (21, 9),
        (30, 9),
        (35, 9),
        (36, 13),
        (45, 13),
        (60, 13),
        (None, 5),
        ("abc", 5),
        (False, 5),
    ]
    for duration, expected in cases:
        assert qb.get_duration_question_count(duration) == expected, f"Failed for duration={duration!r}"


def test_all_builtin_roles_return_13_unique_questions_at_45_minutes():
    assert len(qb.QUESTION_BANK) == 12
    for role_name, pool in qb.QUESTION_BANK.items():
        assert len(pool) >= 13, f"{role_name} only has {len(pool)} questions"
        for mins, expected in [(5, 3), (15, 5), (30, 9), (45, 13)]:
            selected = qb.select_calibrated_questions(
                role=role_name,
                level="Mid Level",
                duration_minutes=mins,
            )
            assert len(selected) == expected, f"{role_name} @ {mins}m returned {len(selected)}"
            assert len({q["id"] for q in selected}) == expected
            assert len({qb.compute_question_hash(q["question"]) for q in selected}) == expected


def test_custom_role_returns_13_unique_non_cloned_questions():
    for mins, expected in [(5, 3), (15, 5), (30, 9), (45, 13)]:
        selected = qb.select_calibrated_questions(
            role="Other / Custom Role",
            level="Senior",
            duration_minutes=mins,
            custom_role_title="Platform Reliability Engineer",
        )
        assert len(selected) == expected
        assert len({q["id"] for q in selected}) == expected
        assert len({qb.compute_question_hash(q["question"]) for q in selected}) == expected
        assert any("Platform Reliability Engineer" in q["question"] for q in selected)


def test_no_within_session_duplication_even_when_history_exhausted():
    pool = qb.QUESTION_BANK["Software Developer"]
    all_ids = [q["id"] for q in pool]
    selected = qb.select_calibrated_questions(
        role="Software Developer",
        level="Senior",
        duration_minutes=45,
        user_history_ids=all_ids,
    )
    assert len(selected) == 13
    assert len({q["id"] for q in selected}) == 13
    assert len({qb.compute_question_hash(q["question"]) for q in selected}) == 13


def test_overflow_duration_and_45m_resume_question_injection():
    assert qb.get_duration_question_count(float("inf")) == 5
    assert qb.get_duration_question_count(float("-inf")) == 5

    selected = qb.select_calibrated_questions(
        role="Software Developer",
        level="Mid Level",
        duration_minutes=45,
        resume_skills=["FastAPI", "Redis", "PostgreSQL"],
        resume_projects=["Distributed Order Matcher"],
    )
    assert len(selected) == 13
    resume_qs = [q for q in selected if str(q.get("id", "")).startswith("resume_")]
    bank_qs = [q for q in selected if not str(q.get("id", "")).startswith("resume_")]
    assert len(resume_qs) == 2
    assert len(bank_qs) == 11
    assert len({q["id"] for q in selected}) == 13
    assert len({qb.compute_question_hash(q["question"]) for q in selected}) == 13
