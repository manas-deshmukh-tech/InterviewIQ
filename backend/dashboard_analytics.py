"""
InterviewIQ Candidate Performance Analytics Engine

Computes evidence-backed interview analytics strictly for an authenticated candidate
from existing `interview_sessions` and `interview_attempts` records without
fabricating scores, mixing users, counting incomplete/demo sessions, or altering
InterviewIQ's existing content-first scoring rules.
"""

from datetime import datetime, timedelta, timezone
import json
import math
from typing import Any, Dict, List, Optional, Tuple

import database as db
import question_bank as qb


INCOMPLETE_STATUSES = {
    "incomplete",
    "abandoned",
    "in_progress",
    "in-progress",
    "cancelled",
    "canceled",
    "aborted",
    "failed",
    "pending",
    "draft",
    "started",
    "partial",
}

INTRO_PATTERNS = (
    "tell me about yourself",
    "introduce yourself",
    "self-introduction",
    "self introduction",
    "walk me through your background",
)

RUBRIC_DEFINITIONS = {
    "correctness": {
        "label": "Correctness",
        "weightPct": 40,
        "measures": "Technical accuracy, alignment with expected concepts, and conceptual validity.",
        "strengthText": "Strong technical correctness across answers",
        "weaknessText": "Technical correctness needs reinforcement",
        "suggestion": "Review core definitions and key engineering trade-offs for missed concepts before your next round.",
        "practiceModuleIdx": 1,
        "practiceModuleTitle": "Technical Problem Articulation",
    },
    "depth": {
        "label": "Depth",
        "weightPct": 25,
        "measures": "Conceptual thoroughness, internal mechanics, complexity reasoning, and edge-case analysis.",
        "strengthText": "Strong conceptual and architectural depth",
        "weaknessText": "Answers stay too high-level in conceptual depth",
        "suggestion": "Explain underlying runtime mechanisms, bottlenecks, and trade-offs rather than stopping at definitions.",
        "practiceModuleIdx": 2,
        "practiceModuleTitle": "System Design & Scalability",
    },
    "clarity": {
        "label": "Clarity",
        "weightPct": 15,
        "measures": "Structured articulation, coherent flow, controlled speaking cadence, and low filler-word usage.",
        "strengthText": "Clear and well-structured communication",
        "weaknessText": "Communication clarity and structure can be sharpened",
        "suggestion": "Structure responses in short signposted points and reduce filler phrases while keeping a steady cadence.",
        "practiceModuleIdx": 3,
        "practiceModuleTitle": "Verbal Delivery & Cadence",
    },
    "examples": {
        "label": "Examples",
        "weightPct": 20,
        "measures": "Practical application via real project citations, STAR structure, and measurable outcomes.",
        "strengthText": "Effective use of practical examples & evidence",
        "weaknessText": "Lack of concrete project examples or measurable impact",
        "suggestion": "Anchor explanations with real projects using the STAR framework and cite measurable results where possible.",
        "practiceModuleIdx": 0,
        "practiceModuleTitle": "STAR Behavioral Framework",
    },
}


def _safe_json_loads(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            return json.loads(raw)
        except Exception:
            return fallback
    return fallback


def _parse_iso_datetime(value: Any) -> Optional[datetime]:
    """Parses ISO-8601 date strings into timezone-aware UTC datetimes."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
        dt = datetime.fromisoformat(normalized)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt
    except Exception:
        return None


def _is_truthy_demo(session: Dict[str, Any], report: Dict[str, Any]) -> bool:
    for flag in (session.get("isDemo"), session.get("is_demo"), report.get("isDemo"), report.get("is_demo")):
        if isinstance(flag, bool) and flag:
            return True
        if isinstance(flag, (int, float)) and flag == 1:
            return True
        if isinstance(flag, str) and flag.strip().lower() in {"true", "1", "yes"}:
            return True
    return False


def _resolve_status(session: Dict[str, Any], report: Dict[str, Any]) -> str:
    raw_status = report.get("status") or session.get("status") or ""
    return str(raw_status).strip()


def _resolve_valid_score(session: Dict[str, Any], report: Dict[str, Any]) -> Optional[int]:
    """Resolves authoritative content score in [0, 100], returning None when missing or invalid."""
    candidates = [
        report.get("overallScore"),
        session.get("overall_score"),
        report.get("overall_score"),
        session.get("overallScore"),
    ]
    for cand in candidates:
        if cand is None or isinstance(cand, bool):
            continue
        try:
            num = float(cand)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(num) or num < 0 or num > 100:
            continue
        return int(round(num))
    return None


def _is_valid_number(value: Any, min_val: float = 0.0, max_val: float = 100.0) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num < min_val or num > max_val:
        return None
    return num


def _is_completed_session(session: Dict[str, Any], report: Dict[str, Any], score: Optional[int]) -> bool:
    """
    Determines whether a persisted session represents an authentic completed interview.
    Excludes demo sessions, explicitly incomplete/abandoned interviews, and broken records
    without valid evaluation data.
    """
    if _is_truthy_demo(session, report):
        return False

    status_lower = _resolve_status(session, report).lower()
    if status_lower in INCOMPLETE_STATUSES:
        return False

    if status_lower == "completed":
        return True

    # Legacy records stored without an explicit status field in interview_sessions:
    # Accept only when a valid numeric score exists and at least answers or metrics are present.
    if not status_lower and score is not None:
        answers = report.get("answers")
        metrics = report.get("metrics") or session.get("metrics")
        if (isinstance(answers, list) and len(answers) > 0) or (isinstance(metrics, dict) and len(metrics) > 0):
            return True
    return False


def _is_self_intro_answer(ans: Dict[str, Any]) -> bool:
    if not isinstance(ans, dict):
        return False
    eval_obj = ans.get("evaluation") if isinstance(ans.get("evaluation"), dict) else {}
    if ans.get("isValidIntro") is True or eval_obj.get("isValidIntro") is True:
        return True
    q_text = str(ans.get("question") or ans.get("questionText") or "").lower()
    return any(pat in q_text for pat in INTRO_PATTERNS)


def _is_answer_attempted(ans: Dict[str, Any]) -> bool:
    if not isinstance(ans, dict):
        return False
    text = str(ans.get("answerText") if ans.get("answerText") is not None else (ans.get("text") or "")).strip()
    if not text or text == "(No answer submitted / Unattempted)":
        return False
    return True


def _extract_answer_dimensions(ans: Dict[str, Any]) -> Dict[str, Optional[float]]:
    eval_obj = ans.get("evaluation") if isinstance(ans.get("evaluation"), dict) else {}
    eval_metrics = eval_obj.get("metrics") if isinstance(eval_obj.get("metrics"), dict) else {}
    rubric = eval_obj.get("explainableRubric") if isinstance(eval_obj.get("explainableRubric"), dict) else {}

    extracted: Dict[str, Optional[float]] = {}
    for dim in ("correctness", "depth", "clarity", "examples"):
        val = _is_valid_number(eval_metrics.get(dim))
        if val is None and isinstance(rubric.get(dim), dict):
            val = _is_valid_number(rubric[dim].get("score"))
        extracted[dim] = val
    return extracted


def _normalize_difficulty(level_str: Any) -> str:
    raw = str(level_str or "").strip()
    if not raw:
        return "Mid Level"
    lower = raw.lower()
    if any(k in lower for k in ("fresher", "entry", "junior", "intern")):
        return "Fresher / Entry"
    if any(k in lower for k in ("staff", "principal", "architect")):
        return "Staff / Architect"
    if any(k in lower for k in ("senior", "lead")):
        return "Senior"
    if any(k in lower for k in ("mid", "intermediate")):
        return "Mid Level"
    return raw


def _difficulty_sort_key(level: str) -> Tuple[int, str]:
    order = {
        "Fresher / Entry": 0,
        "Mid Level": 1,
        "Senior": 2,
        "Staff / Architect": 3,
    }
    return (order.get(level, 99), level.lower())


def _map_topic_to_practice_module(topic: str, role: str = "") -> Tuple[int, str]:
    combined = f"{topic} {role}".lower()
    if any(k in combined for k in ("star", "behavior", "conflict", "team", "story", "example")):
        return (0, "STAR Behavioral Framework")
    if any(k in combined for k in ("system design", "scalab", "microserv", "caching", "cache", "distribut", "architecture", "database", "index", "sql")):
        return (2, "System Design & Scalability")
    if any(k in combined for k in ("clarity", "verbal", "cadence", "pace", "filler", "communication", "delivery")):
        return (3, "Verbal Delivery & Cadence")
    if any(k in combined for k in ("hr", "cultural", "fresher", "intro", "leadership", "career", "salary")):
        return (5, "Executive & Cultural Fit (HR)")
    return (1, "Technical Problem Articulation")


def _extract_session_topics(report: Dict[str, Any], attempt_row: Optional[Dict[str, Any]]) -> Dict[str, float]:
    """Extracts verified topic scores (0..100) from a completed session or matching attempt."""
    topics_map: Dict[str, float] = {}

    tb = report.get("topicBreakdown")
    if isinstance(tb, dict) and isinstance(tb.get("topics"), dict):
        for t_name, t_info in tb["topics"].items():
            if isinstance(t_info, dict):
                val = _is_valid_number(t_info.get("averageScore"))
                if val is not None:
                    topics_map[str(t_name)] = val

    if not topics_map and isinstance(report.get("topicScores"), dict):
        for t_name, t_val in report["topicScores"].items():
            val = _is_valid_number(t_val.get("averageScore") if isinstance(t_val, dict) else t_val)
            if val is not None:
                topics_map[str(t_name)] = val

    if not topics_map and isinstance(attempt_row, dict):
        t_scores = attempt_row.get("topicScores")
        if isinstance(t_scores, dict):
            for t_name, t_val in t_scores.items():
                val = _is_valid_number(t_val.get("averageScore") if isinstance(t_val, dict) else t_val)
                if val is not None:
                    topics_map[str(t_name)] = val

    return topics_map


def compute_dashboard_analytics(
    sessions: List[Dict[str, Any]],
    attempts: Optional[List[Dict[str, Any]]] = None,
    user: Optional[Dict[str, Any]] = None,
    date_range: str = "all",
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """
    Aggregates authentic interview analytics for a single candidate.
    Pure function — works both from FastAPI endpoint and standalone unit tests.
    """
    clean_range = (date_range or "all").strip().lower()
    if clean_range not in {"all", "30d", "90d"}:
        raise ValueError("Unsupported date range. Must be one of: all, 30d, 90d.")

    reference_now = now_utc or datetime.now(timezone.utc)
    if reference_now.tzinfo is None:
        reference_now = reference_now.replace(tzinfo=timezone.utc)

    cutoff: Optional[datetime] = None
    if clean_range == "30d":
        cutoff = reference_now - timedelta(days=30)
    elif clean_range == "90d":
        cutoff = reference_now - timedelta(days=90)

    user_id = str((user or {}).get("id") or "").strip()

    # Index attempts by interview_id in O(M) to avoid nested lookups
    attempts_by_interview_id: Dict[str, Dict[str, Any]] = {}
    for att in (attempts or []):
        if user_id and att.get("userId") and str(att.get("userId")).strip() != user_id:
            continue
        inv_id = str(att.get("interviewId") or att.get("interview_id") or "").strip()
        if inv_id:
            attempts_by_interview_id[inv_id] = att

    completed_records: List[Dict[str, Any]] = []
    incomplete_count = 0

    for raw in (sessions or []):
        if not isinstance(raw, dict):
            continue

        # Defensive user isolation check even after SQL WHERE filter
        rec_uid = str(raw.get("user_id") or raw.get("userId") or "").strip()
        if user_id and rec_uid and rec_uid != user_id:
            continue

        report = _safe_json_loads(raw.get("report"), None)
        if not isinstance(report, dict):
            report = _safe_json_loads(raw.get("report_json"), {})
        if not isinstance(report, dict):
            report = {}
        nested_report = _safe_json_loads(report.get("report"), None)
        if isinstance(nested_report, dict):
            report = {**nested_report, **report}

        if _is_truthy_demo(raw, report):
            continue

        score = _resolve_valid_score(raw, report)
        status_raw = _resolve_status(raw, report)
        if status_raw.lower() in INCOMPLETE_STATUSES:
            incomplete_count += 1
            continue

        if not _is_completed_session(raw, report, score):
            if score is None or status_raw:
                incomplete_count += 1
            continue

        date_str = raw.get("created_at") or raw.get("date") or report.get("date") or report.get("created_at")
        parsed_dt = _parse_iso_datetime(date_str)

        role_raw = raw.get("role") or report.get("role") or "Software Developer"
        custom_role = report.get("customRoleTitle") or raw.get("customRoleTitle") or ""
        display_role = custom_role.strip() if (str(role_raw).lower().startswith("other") and custom_role.strip()) else str(role_raw).strip()
        level_norm = _normalize_difficulty(raw.get("level") or report.get("level"))

        raw_duration = raw.get("timerMinutes") or report.get("timerMinutes") or report.get("durationMinutes")
        duration_val = _is_valid_number(raw_duration, min_val=1, max_val=240)
        duration_mins = int(round(duration_val)) if duration_val is not None else None

        answers = report.get("answers") if isinstance(report.get("answers"), list) else []
        attempted_answers_count: Optional[int] = None
        if len(answers) > 0:
            attempted_answers_count = sum(1 for a in answers if _is_answer_attempted(a))
        else:
            q_cnt = _is_valid_number(raw.get("questionsCount") or report.get("questionsCount"), min_val=0, max_val=200)
            if q_cnt is not None and score is not None:
                attempted_answers_count = int(q_cnt)

        session_metrics = _safe_json_loads(raw.get("metrics"), None)
        if not isinstance(session_metrics, dict):
            session_metrics = _safe_json_loads(raw.get("metrics_json"), None)
        if not isinstance(session_metrics, dict):
            session_metrics = report.get("metrics") if isinstance(report.get("metrics"), dict) else {}

        attempt_num_val = _is_valid_number(
            raw.get("attempt_number") or raw.get("attemptNumber") or report.get("attemptNumber") or report.get("attempt_number"),
            min_val=1,
            max_val=500,
        )
        attempt_num = int(attempt_num_val) if attempt_num_val is not None else 1

        completed_records.append({
            "id": str(raw.get("id") or report.get("id") or ""),
            "title": str(raw.get("title") or report.get("title") or f"{display_role} Interview"),
            "role": display_role,
            "rawRole": str(role_raw),
            "category": str(raw.get("category") or report.get("category") or display_role),
            "level": level_norm,
            "durationMinutes": duration_mins,
            "score": score,
            "date": parsed_dt.isoformat() if parsed_dt else (str(date_str) if date_str else None),
            "parsedDt": parsed_dt,
            "attemptNumber": attempt_num,
            "status": status_raw or "Completed",
            "questionsAnswered": attempted_answers_count,
            "questionsTotal": len(answers) if answers else (attempted_answers_count or 0),
            "answers": answers,
            "metrics": session_metrics,
            "report": report,
            "attemptRow": attempts_by_interview_id.get(str(raw.get("id") or "")),
        })

    total_all_time_completed = len(completed_records)

    # Apply date filter when requested
    if cutoff is not None:
        filtered_records = [
            rec for rec in completed_records
            if rec["parsedDt"] is not None and rec["parsedDt"] >= cutoff
        ]
    else:
        filtered_records = list(completed_records)

    # Sort chronologically ascending (records without valid date sort earliest by ID)
    min_dt = datetime.min.replace(tzinfo=timezone.utc)
    filtered_records.sort(key=lambda r: (r["parsedDt"] or min_dt, r["attemptNumber"], r["id"]))

    total_completed = len(filtered_records)
    if total_completed == 0:
        state = "empty"
    elif total_completed == 1:
        state = "single"
    else:
        state = "multi"

    scored_records = [r for r in filtered_records if r["score"] is not None]
    valid_scores = [r["score"] for r in scored_records]

    avg_score = round(sum(valid_scores) / len(valid_scores), 1) if valid_scores else None
    highest_score = max(valid_scores) if valid_scores else None
    latest_score = scored_records[-1]["score"] if scored_records else None
    latest_date = filtered_records[-1]["date"] if filtered_records else None

    trend_delta: Optional[float] = None
    delta_from_previous: Optional[float] = None
    trend_direction = "insufficient_data"
    if len(scored_records) >= 2:
        trend_delta = round(float(scored_records[-1]["score"] - scored_records[0]["score"]), 1)
        delta_from_previous = round(float(scored_records[-1]["score"] - scored_records[-2]["score"]), 1)
        if trend_delta >= 3:
            trend_direction = "improving"
        elif trend_delta <= -3:
            trend_direction = "declining"
        else:
            trend_direction = "consistent"

    q_answered_values = [r["questionsAnswered"] for r in filtered_records if r["questionsAnswered"] is not None]
    questions_answered = sum(q_answered_values) if q_answered_values else None
    questions_total = sum(r["questionsTotal"] for r in filtered_records)

    # Trend chart points (valid chronological scored interviews)
    trend_points: List[Dict[str, Any]] = []
    for idx, rec in enumerate(scored_records, start=1):
        trend_points.append({
            "index": idx,
            "id": rec["id"],
            "date": rec["date"],
            "role": rec["role"],
            "level": rec["level"],
            "score": rec["score"],
            "durationMinutes": rec["durationMinutes"],
            "questionsAnswered": rec["questionsAnswered"],
            "attemptNumber": rec["attemptNumber"],
            "status": rec["status"],
        })

    # Rubric-wise Performance (respecting separate self-introduction rubric)
    dim_buckets: Dict[str, List[float]] = {k: [] for k in ("correctness", "depth", "clarity", "examples")}
    self_intro_scores: List[float] = []
    answer_level_eval_count = 0
    session_level_fallback_sessions = 0

    for rec in filtered_records:
        answers = rec["answers"]
        rec_had_answer_dims = False
        if answers:
            for ans in answers:
                if not _is_answer_attempted(ans):
                    continue
                eval_obj = ans.get("evaluation") if isinstance(ans.get("evaluation"), dict) else {}
                if _is_self_intro_answer(ans):
                    intro_score = _is_valid_number(eval_obj.get("overallScore"))
                    if intro_score is not None:
                        self_intro_scores.append(intro_score)
                    # Self-introduction uses a separate 4-pillar rubric; keep standard technical/behavioral rubric pure.
                    continue

                dims = _extract_answer_dimensions(ans)
                if any(v is not None for v in dims.values()):
                    rec_had_answer_dims = True
                    answer_level_eval_count += 1
                    for d_key, d_val in dims.items():
                        if d_val is not None:
                            dim_buckets[d_key].append(d_val)

        # Fallback to session-level metrics ONLY if answer-level rubric is absent on that session
        # and at least one dimension has a non-zero authentic measurement (or session score == 0).
        if not rec_had_answer_dims and isinstance(rec["metrics"], dict):
            m = rec["metrics"]
            cand_dims = {d: _is_valid_number(m.get(d)) for d in ("correctness", "depth", "clarity", "examples")}
            has_any = any(v is not None for v in cand_dims.values())
            all_zero = all(v == 0 for v in cand_dims.values() if v is not None)
            if has_any and (not all_zero or rec["score"] == 0):
                session_level_fallback_sessions += 1
                for d_key, d_val in cand_dims.items():
                    if d_val is not None:
                        dim_buckets[d_key].append(d_val)

    dimensions_out: List[Dict[str, Any]] = []
    any_dimension_available = False
    for d_key in ("correctness", "depth", "clarity", "examples"):
        vals = dim_buckets[d_key]
        meta = RUBRIC_DEFINITIONS[d_key]
        if vals:
            any_dimension_available = True
            d_avg = round(sum(vals) / len(vals), 1)
            band = (
                "Strong" if d_avg >= 80
                else "Proficient" if d_avg >= 70
                else "Developing" if d_avg >= 55
                else "Needs Focus"
            )
            dimensions_out.append({
                "key": d_key,
                "label": meta["label"],
                "weightPct": meta["weightPct"],
                "score": d_avg,
                "band": band,
                "sampleCount": len(vals),
                "measures": meta["measures"],
            })
        else:
            dimensions_out.append({
                "key": d_key,
                "label": meta["label"],
                "weightPct": meta["weightPct"],
                "score": None,
                "band": "Unavailable",
                "sampleCount": 0,
                "measures": meta["measures"],
            })

    limitation_note: Optional[str] = None
    if total_completed > 0 and not any_dimension_available:
        limitation_note = (
            "Dimension-level rubric scores (Correctness, Depth, Clarity, Examples) are unavailable "
            "on these saved interview records."
        )
    elif self_intro_scores and answer_level_eval_count == 0 and session_level_fallback_sessions == 0:
        limitation_note = (
            "Self-introduction responses are scored with InterviewIQ's dedicated 4-pillar introduction "
            "rubric and reported separately from technical/behavioral rubric dimensions."
        )

    rubric_breakdown = {
        "available": any_dimension_available,
        "evaluatedAnswerCount": answer_level_eval_count,
        "sessionFallbackCount": session_level_fallback_sessions,
        "selfIntroSeparateCount": len(self_intro_scores),
        "selfIntroAverageScore": round(sum(self_intro_scores) / len(self_intro_scores), 1) if self_intro_scores else None,
        "limitationNote": limitation_note,
        "dimensions": dimensions_out,
    }

    # Role-wise & Difficulty-wise aggregation
    role_groups: Dict[str, List[Dict[str, Any]]] = {}
    diff_groups: Dict[str, List[Dict[str, Any]]] = {}
    for rec in filtered_records:
        role_groups.setdefault(rec["role"], []).append(rec)
        diff_groups.setdefault(rec["level"], []).append(rec)

    role_performance: List[Dict[str, Any]] = []
    for role_name, items in role_groups.items():
        r_scores = [i["score"] for i in items if i["score"] is not None]
        role_performance.append({
            "role": role_name,
            "category": items[-1]["category"],
            "completedCount": len(items),
            "averageScore": round(sum(r_scores) / len(r_scores), 1) if r_scores else None,
            "bestScore": max(r_scores) if r_scores else None,
            "latestScore": r_scores[-1] if r_scores else None,
            "latestDate": items[-1]["date"],
        })
    role_performance.sort(key=lambda r: (-r["completedCount"], -(r["averageScore"] or 0), r["role"]))

    difficulty_performance: List[Dict[str, Any]] = []
    for lvl, items in diff_groups.items():
        d_scores = [i["score"] for i in items if i["score"] is not None]
        d_avg = round(sum(d_scores) / len(d_scores), 1) if d_scores else None
        if len(d_scores) < 2 or d_avg is None:
            readiness_note = "Complete at least 2 interviews at this level to assess readiness reliably."
        elif d_avg >= 80:
            readiness_note = "Strong consistency at this level — ready to challenge the next difficulty tier."
        elif d_avg >= 65:
            readiness_note = "Solid foundation; refine weak topics before stepping up difficulty."
        else:
            readiness_note = "Build core consistency at this level before advancing."
        difficulty_performance.append({
            "level": lvl,
            "completedCount": len(items),
            "averageScore": d_avg,
            "bestScore": max(d_scores) if d_scores else None,
            "latestScore": d_scores[-1] if d_scores else None,
            "readinessNote": readiness_note,
        })
    difficulty_performance.sort(key=lambda d: _difficulty_sort_key(d["level"]))

    # Topic aggregation across completed sessions in filtered range
    topic_observations: Dict[str, List[Tuple[float, str]]] = {}
    for rec in filtered_records:
        tmap = _extract_session_topics(rec["report"], rec["attemptRow"])
        for topic_name, t_score in tmap.items():
            topic_observations.setdefault(topic_name, []).append((t_score, rec["role"]))

    # Strengths & Areas to Improve (evidence-gated)
    strengths: List[Dict[str, Any]] = []
    weaknesses: List[Dict[str, Any]] = []
    recommendations: List[Dict[str, Any]] = []

    min_dim_samples = 2
    for d_info in dimensions_out:
        d_key = d_info["key"]
        d_score = d_info["score"]
        samples = d_info["sampleCount"]
        if d_score is None or samples < min_dim_samples:
            continue
        meta = RUBRIC_DEFINITIONS[d_key]
        if d_score >= 75:
            strengths.append({
                "source": "rubric",
                "dimension": meta["label"],
                "score": d_score,
                "evidenceCount": samples,
                "title": meta["strengthText"],
                "explanation": f"Averaged {d_score}% across {samples} evaluated responses.",
                "evidence": f"Rubric weight {meta['weightPct']}% • Consistent performance in {meta['label'].lower()}.",
                "suggestion": "Keep applying this strength consistently on higher difficulty tiers.",
            })
        elif d_score < 68:
            weaknesses.append({
                "source": "rubric",
                "dimension": meta["label"],
                "score": d_score,
                "evidenceCount": samples,
                "title": meta["weaknessText"],
                "explanation": f"Averaged {d_score}% across {samples} evaluated responses (below 68% target).",
                "evidence": f"Evaluated across {samples} answers ({meta['weightPct']}% rubric weight).",
                "suggestion": meta["suggestion"],
            })
            recommendations.append({
                "id": f"rec_dim_{d_key}",
                "priority": "High" if d_score < 55 else "Medium",
                "title": f"Strengthen {meta['label']} ({d_score}% avg)",
                "reason": meta["suggestion"],
                "evidence": f"Based on {samples} evaluated responses averaging {d_score}% in {meta['label']}.",
                "actionLabel": f"Open {meta['practiceModuleTitle']}",
                "targetTab": "practice_learn",
                "targetPracticeIdx": meta["practiceModuleIdx"],
                "targetRole": role_performance[0]["role"] if role_performance else None,
            })

    # Topic-level insights (require repeated evidence when multiple sessions exist,
    # or >= 2 topic observations / explicit weakness from multi-question breakdown)
    topic_entries: List[Tuple[str, float, int, str]] = []
    for t_name, obs in topic_observations.items():
        t_avg = round(sum(o[0] for o in obs) / len(obs), 1)
        primary_role = obs[-1][1]
        topic_entries.append((t_name, t_avg, len(obs), primary_role))

    topic_entries.sort(key=lambda item: (item[1], -item[2]))  # lowest score first

    for t_name, t_avg, t_count, t_role in topic_entries:
        # Require at least 2 observations for multi-session history, or allow >=1 when only 1 completed session has topic data
        has_enough_evidence = t_count >= 2 or (total_completed == 1 and t_count >= 1)
        if not has_enough_evidence:
            continue
        mod_idx, mod_title = _map_topic_to_practice_module(t_name, t_role)
        if t_avg >= 78:
            strengths.append({
                "source": "topic",
                "dimension": t_name,
                "score": t_avg,
                "evidenceCount": t_count,
                "title": f"Strong command of {t_name}",
                "explanation": f"Scored {t_avg}% average across {t_count} {t_role} evaluation{'s' if t_count > 1 else ''}.",
                "evidence": f"Verified in topic-level evaluation breakdown ({t_count}x).",
                "suggestion": f"Challenge Senior or Staff-level scenarios involving {t_name}.",
            })
        elif t_avg < 68:
            weaknesses.append({
                "source": "topic",
                "dimension": t_name,
                "score": t_avg,
                "evidenceCount": t_count,
                "title": f"Needs improvement in {t_name}",
                "explanation": f"Scored {t_avg}% average across {t_count} evaluation{'s' if t_count > 1 else ''}.",
                "evidence": f"Flagged in {t_count} {t_role} topic breakdown{'s' if t_count > 1 else ''}.",
                "suggestion": f"Practice core {t_name} concepts and retake a focused {t_role} round.",
            })
            recommendations.append({
                "id": f"rec_topic_{qb.compute_question_hash(t_name)}",
                "priority": "High" if t_avg < 50 else "Medium",
                "title": f"Practice {t_name} ({t_avg}% avg)",
                "reason": f"Your {t_role} answers scored {t_avg}% on {t_name}. Targeted drills will raise this topic above 70%.",
                "evidence": f"Derived from {t_count} recorded {t_name} topic evaluation{'s' if t_count > 1 else ''}.",
                "actionLabel": f"Open {mod_title}",
                "targetTab": "practice_learn",
                "targetPracticeIdx": mod_idx,
                "targetRole": t_role,
            })

    # If multiple completed sessions show lower performance in a specific role (< 68% with >=2 attempts)
    for r_info in role_performance:
        if r_info["completedCount"] >= 2 and r_info["averageScore"] is not None and r_info["averageScore"] < 68:
            rec_id = f"rec_role_{qb.compute_question_hash(r_info['role'])}"
            if len(recommendations) < 6:
                mod_idx, mod_title = _map_topic_to_practice_module(r_info["role"], r_info["role"])
                recommendations.append({
                    "id": rec_id,
                    "priority": "High" if r_info["averageScore"] < 55 else "Medium",
                    "title": f"Target {r_info['role']} Mock Practice ({r_info['averageScore']}% avg)",
                    "reason": f"Across {r_info['completedCount']} {r_info['role']} interviews, your average is {r_info['averageScore']}%. Focused practice can lift consistency.",
                    "evidence": f"Best score: {r_info['bestScore']}%, Latest: {r_info['latestScore']}%.",
                    "actionLabel": f"Open {mod_title}",
                    "targetTab": "practice_learn",
                    "targetPracticeIdx": mod_idx,
                    "targetRole": r_info["role"],
                })

    # Order strengths descending by score and weaknesses ascending by score
    strengths.sort(key=lambda s: (-(s["score"] or 0), -s["evidenceCount"]))
    weaknesses.sort(key=lambda w: ((w["score"] or 100), -w["evidenceCount"]))
    recommendations.sort(key=lambda rec: (0 if rec["priority"] == "High" else 1, rec["title"]))

    # Recent interviews (newest first, up to 10)
    recent_desc = list(reversed(filtered_records))[:10]
    recent_interviews = [
        {
            "id": r["id"],
            "title": r["title"],
            "role": r["role"],
            "category": r["category"],
            "level": r["level"],
            "durationMinutes": r["durationMinutes"],
            "score": r["score"],
            "date": r["date"],
            "questionsAnswered": r["questionsAnswered"],
            "questionsTotal": r["questionsTotal"],
            "attemptNumber": r["attemptNumber"],
            "status": r["status"],
        }
        for r in recent_desc
    ]

    # Authentic Learning Progress summary (strictly factual, no invented streaks/hours)
    active_days = sorted({
        r["parsedDt"].date().isoformat()
        for r in filtered_records
        if r["parsedDt"] is not None
    })
    consistency_summary: Optional[str] = None
    if len(active_days) >= 2:
        consistency_summary = f"Active across {len(active_days)} distinct days ({active_days[0]} to {active_days[-1]})."
    elif len(active_days) == 1:
        consistency_summary = f"1 active interview day recorded ({active_days[0]})."

    learning_progress = {
        "totalCompleted": total_completed,
        "questionsAnswered": questions_answered,
        "rolesExplored": len(role_performance),
        "activeDaysCount": len(active_days),
        "consistencySummary": consistency_summary,
        "practiceSessionsTracked": False,
        "practiceSessionsNote": "Standalone Practice & Learn module completions are not persisted separately in the database.",
    }

    safe_user = {
        "id": (user or {}).get("id"),
        "name": (user or {}).get("name"),
        "email": (user or {}).get("email"),
        "role": (user or {}).get("role") or "Candidate",
        "targetRole": (user or {}).get("targetRole") or (user or {}).get("target_role"),
        "level": (user or {}).get("level"),
    }

    return {
        "user": safe_user,
        "dateRange": clean_range,
        "state": state,
        "hasFilteredEmpty": total_all_time_completed > 0 and total_completed == 0,
        "summary": {
            "totalAllTimeCompleted": total_all_time_completed,
            "totalCompleted": total_completed,
            "incompleteExcludedCount": incomplete_count,
            "averageScore": avg_score,
            "highestScore": highest_score,
            "latestScore": latest_score,
            "latestInterviewDate": latest_date,
            "trendDelta": trend_delta,
            "deltaFromPrevious": delta_from_previous,
            "trendDirection": trend_direction,
            "questionsAnswered": questions_answered,
            "questionsTotal": questions_total,
        },
        "trend": trend_points,
        "rubricBreakdown": rubric_breakdown,
        "strengths": strengths[:6],
        "weaknesses": weaknesses[:6],
        "rolePerformance": role_performance,
        "difficultyPerformance": difficulty_performance,
        "recentInterviews": recent_interviews,
        "recommendations": recommendations[:6],
        "learningProgress": learning_progress,
    }


def get_student_dashboard_analytics(
    user: Dict[str, Any],
    date_range: str = "all",
    use_test_db: bool = False,
) -> Dict[str, Any]:
    """
    Loads all sessions and attempts for the authenticated user with at most two
    parameterized database queries (zero N+1 queries) and computes analytics.
    """
    user_id = str(user["id"])
    sessions = db.list_interviews(user_id=user_id, use_test_db=use_test_db)

    with db.get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM interview_attempts
            WHERE user_id = ?
            ORDER BY created_at ASC, attempt_number ASC
            """,
            (user_id,),
        )
        attempt_rows = cursor.fetchall()

    attempts: List[Dict[str, Any]] = []
    for row in attempt_rows:
        d = dict(row)
        d["topicScores"] = _safe_json_loads(d.get("topic_scores_json"), {})
        d["userId"] = d.get("user_id")
        d["interviewId"] = d.get("interview_id")
        attempts.append(d)

    return compute_dashboard_analytics(
        sessions=sessions,
        attempts=attempts,
        user=user,
        date_range=date_range,
    )
