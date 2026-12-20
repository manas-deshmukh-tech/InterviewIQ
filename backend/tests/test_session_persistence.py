"""Regression tests for interview session persistence ordering in backend/main.py."""

import os
import sys
from unittest.mock import patch

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import main


def _sample_payload():
    return {
        "id": "inv_test_order_1",
        "role": "Software Developer",
        "level": "Mid Level",
        "overallScore": 80,
        "answers": [{"questionId": "q1", "question": "Explain REST.", "score": 80}],
    }


def _sample_user():
    return {"id": "usr_1", "email": "cand@example.com", "role": "Candidate"}


def test_primary_save_permission_error_skips_history_and_attempt():
    with (
        patch.object(main.db, "get_interview_by_id", return_value=None),
        patch.object(main.db, "get_candidate_attempts_for_role", return_value=[]),
        patch.object(main.db, "get_focus_events_for_interview", return_value=[]),
        patch.object(main.db, "save_interview", side_effect=PermissionError("Forbidden")),
        patch.object(main.db, "record_question_history") as mock_hist,
        patch.object(main.db, "save_interview_attempt") as mock_attempt,
    ):
        with pytest.raises(HTTPException) as exc_info:
            main.create_interview_session(_sample_payload(), _sample_user())
        assert exc_info.value.status_code == 403
        mock_hist.assert_not_called()
        mock_attempt.assert_not_called()


def test_primary_save_db_error_skips_history_and_attempt():
    with (
        patch.object(main.db, "get_interview_by_id", return_value=None),
        patch.object(main.db, "get_candidate_attempts_for_role", return_value=[]),
        patch.object(main.db, "get_focus_events_for_interview", return_value=[]),
        patch.object(main.db, "save_interview", side_effect=RuntimeError("DB down")),
        patch.object(main.db, "record_question_history") as mock_hist,
        patch.object(main.db, "save_interview_attempt") as mock_attempt,
    ):
        with pytest.raises(RuntimeError, match="DB down"):
            main.create_interview_session(_sample_payload(), _sample_user())
        mock_hist.assert_not_called()
        mock_attempt.assert_not_called()


def test_successful_save_records_history_and_attempt_after_primary():
    call_order = []

    def _save(data, enforced_user_id=None):
        call_order.append("save_interview")
        return {"id": data["id"], "user_id": enforced_user_id}

    def _hist(**kwargs):
        call_order.append("record_question_history")

    def _attempt(**kwargs):
        call_order.append("save_interview_attempt")
        return {"attemptNumber": 1}

    with (
        patch.object(main.db, "get_interview_by_id", return_value=None),
        patch.object(main.db, "get_candidate_attempts_for_role", return_value=[]),
        patch.object(main.db, "get_focus_events_for_interview", return_value=[]),
        patch.object(main.db, "save_interview", side_effect=_save),
        patch.object(main.db, "record_question_history", side_effect=_hist),
        patch.object(main.db, "save_interview_attempt", side_effect=_attempt),
    ):
        res = main.create_interview_session(_sample_payload(), _sample_user())

    assert res["success"] is True
    assert call_order == [
        "save_interview",
        "record_question_history",
        "save_interview_attempt",
    ]


def test_secondary_history_and_attempt_failures_do_not_break_saved_session():
    with (
        patch.object(main.db, "get_interview_by_id", return_value=None),
        patch.object(main.db, "get_candidate_attempts_for_role", return_value=[]),
        patch.object(main.db, "get_focus_events_for_interview", return_value=[]),
        patch.object(main.db, "save_interview", return_value={"id": "inv_test_order_1"}),
        patch.object(main.db, "record_question_history", side_effect=RuntimeError("hist fail")),
        patch.object(main.db, "save_interview_attempt", side_effect=RuntimeError("attempt fail")),
    ):
        res = main.create_interview_session(_sample_payload(), _sample_user())

    assert res["success"] is True
    assert res["interview"]["id"] == "inv_test_order_1"
