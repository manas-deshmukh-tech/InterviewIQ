"""Regression tests for P1 Step 3 backend telemetry handling (no fabricated 135 WPM)."""

import sys
import os

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from nlp_analyzer import NLPInterviewAnalyzer
from ai_service import validate_and_sanitize_ai_evaluation


def test_nlp_analyzer_does_not_fabricate_135_wpm_when_missing_or_zero():
    analyzer = NLPInterviewAnalyzer()

    for telemetry in [{}, {"avgPaceWpm": None}, {"avgPaceWpm": 0}]:
        res = analyzer.analyze_answer(
            question="Explain database indexing.",
            answer="B-Tree indexes speed up query lookups by reducing disk scans.",
            ideal_answer="B-Tree indexes speed up lookups.",
            ideal_keywords=["b-tree", "indexes", "lookups"],
            delivery_telemetry=telemetry,
        )
        pace = res["deliveryAnalysis"]["pace"]
        assert pace["wpm"] is None
        assert pace["status"] == "Not Measured"


def test_ai_service_sanitizer_does_not_fabricate_135_wpm_when_missing_or_zero():
    base_raw = {
        "overallScore": 75,
        "isOffTopic": False,
        "rubric": {
            "correctness": {"score": 75, "evaluation": "Good", "evidence": "B-Tree"},
            "depth": {"score": 75, "evaluation": "Good", "evidence": "O(log N)"},
            "clarity": {"score": 75, "evaluation": "Clear", "evidence": "Structured"},
            "examples": {"score": 75, "evaluation": "Good", "evidence": "Production DB"},
        },
        "feedbackSummary": "Solid answer.",
        "coachingTips": [],
        "adaptiveFollowUpQuestion": "How do composite indexes work?",
    }

    for telemetry in [{}, {"avgPaceWpm": None}, {"avgPaceWpm": 0}]:
        res = validate_and_sanitize_ai_evaluation(
            parsed=dict(base_raw),
            text="B-Tree indexes speed up query lookups.",
            telemetry=telemetry,
            model="gpt-4o-mini",
            provider="openai",
        )
        pace = res["deliveryAnalysis"]["pace"]
        assert pace["wpm"] is None
        assert pace["status"] == "Not Measured"

    spoken = validate_and_sanitize_ai_evaluation(
        parsed=dict(base_raw),
        text="B-Tree indexes speed up query lookups.",
        telemetry={"avgPaceWpm": 140, "fillerWordsCount": 1},
        model="gpt-4o-mini",
        provider="openai",
    )
    assert spoken["deliveryAnalysis"]["pace"]["wpm"] == 140
    assert spoken["deliveryAnalysis"]["pace"]["status"] == "Optimal"
