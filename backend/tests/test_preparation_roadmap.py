"""
InterviewIQ — My Preparation Personalized Roadmap Backend Test Suite

Verifies track selection, experience-level calibration, custom target fallback,
authenticated ownership, topic status persistence across logins, input validation,
target/level switches preserving prior progress without auto-completing new topics,
and SQLite/MySQL migration compatibility using an isolated temporary SQLite DB.
"""

import os
import sys
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
import preparation_roadmap as prep
from main import app


@pytest.fixture()
def isolated_sqlite_client(tmp_path, monkeypatch):
    """Uses an isolated temporary SQLite database without touching backend/interviewiq.db."""
    temp_db = str(tmp_path / "preparation_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    # Re-running init_db must stay idempotent and preserve schema & data
    db.init_db()
    with TestClient(app) as client:
        yield client


def _register_and_login(client, name: str, email: str, target_role=None, level=None):
    captured = {}

    def fake_send_otp(recipient_email: str, otp: str, user_name: str = ""):
        captured["otp"] = otp
        return True

    payload = {
        "name": name,
        "email": email,
        "password": "Password123!",
        "consent": True,
    }
    if target_role is not None:
        payload["targetRole"] = target_role
    if level is not None:
        payload["level"] = level

    with patch("email_service.send_otp_email", side_effect=fake_send_otp):
        reg_res = client.post("/api/auth/register", json=payload)
    assert reg_res.status_code == 201, reg_res.text

    verify_res = client.post("/api/auth/verify-otp", json={"email": email, "otp": captured["otp"]})
    assert verify_res.status_code == 200, verify_res.text
    data = verify_res.json()
    return data["user"], {"Authorization": f"Bearer {data['access_token']}"}


def test_preparation_endpoints_require_authentication(isolated_sqlite_client):
    assert isolated_sqlite_client.get("/api/preparation").status_code == 401
    assert isolated_sqlite_client.get("/api/preparation/summary").status_code == 401
    assert isolated_sqlite_client.put(
        "/api/preparation/topics/prep-tech-tradeoffs",
        json={"status": "completed"},
    ).status_code == 401


def test_track_personalization_and_custom_fallback(isolated_sqlite_client):
    # Technical Python track includes Programming & DSA
    _, py_headers = _register_and_login(
        isolated_sqlite_client, "Dev Python", "py@example.com", "Python Developer", "Entry Level"
    )
    py_res = isolated_sqlite_client.get("/api/preparation", headers=py_headers)
    assert py_res.status_code == 200
    py_prep = py_res.json()["preparation"]
    assert py_prep["isTrackSet"] is True
    assert py_prep["targetTrack"] == "Python Developer"
    assert py_prep["isCustomTrack"] is False
    py_cats = [c["name"] for c in py_prep["categories"]]
    assert "Programming" in py_cats
    assert "Data Structures and Algorithms" in py_cats
    assert py_prep["categories"][0]["name"] == "Fundamentals"  # Entry foundation-first

    # Non-coding HR track excludes irrelevant DSA/coding categories
    _, hr_headers = _register_and_login(
        isolated_sqlite_client, "Hina HR", "hr@example.com", "HR Interview", "Mid Level"
    )
    hr_prep = isolated_sqlite_client.get("/api/preparation", headers=hr_headers).json()["preparation"]
    hr_cats = [c["name"] for c in hr_prep["categories"]]
    assert "HR and Behavioral Preparation" in hr_cats
    assert "Data Structures and Algorithms" not in hr_cats

    # Custom target preserves user custom name and never silently becomes Full Stack Engineer
    _, custom_headers = _register_and_login(
        isolated_sqlite_client, "Rhea Cloud", "rhea@example.com", "Cloud DevOps Architect", "Mid Level"
    )
    custom_prep = isolated_sqlite_client.get("/api/preparation", headers=custom_headers).json()["preparation"]
    assert custom_prep["isTrackSet"] is True
    assert custom_prep["isCustomTrack"] is True
    assert custom_prep["targetTrack"] == "Cloud DevOps Architect"
    assert "Full Stack" not in str(custom_prep["targetTrack"])
    assert any("Cloud DevOps Architect" in t["title"] for t in custom_prep["topics"])


def test_experience_level_adaptation_entry_vs_senior(isolated_sqlite_client):
    _, entry_headers = _register_and_login(
        isolated_sqlite_client, "Entry Dev", "entry@example.com", "Software Developer", "Entry Level"
    )
    _, senior_headers = _register_and_login(
        isolated_sqlite_client, "Senior Dev", "senior@example.com", "Software Developer", "Senior Level"
    )

    entry_prep = isolated_sqlite_client.get("/api/preparation", headers=entry_headers).json()["preparation"]
    senior_prep = isolated_sqlite_client.get("/api/preparation", headers=senior_headers).json()["preparation"]

    entry_by_id = {t["id"]: t for t in entry_prep["topics"]}
    senior_by_id = {t["id"]: t for t in senior_prep["topics"]}

    assert entry_by_id["fund-cs-basics"]["priority"] == "High"
    assert senior_by_id["fund-cs-basics"]["priority"] == "Low"
    assert entry_by_id["core-system-design"]["priority"] == "Low"
    assert senior_by_id["core-system-design"]["priority"] == "High"

    # Entry orders Fundamentals category first; Senior elevates High-priority Core architecture categories first
    assert entry_prep["categories"][0]["name"] == "Fundamentals"
    assert senior_prep["categories"][0]["name"] == "Core Engineering Concepts"


def test_unset_track_and_level_avoid_fake_defaults(isolated_sqlite_client):
    _, headers = _register_and_login(isolated_sqlite_client, "New Student", "new@example.com")
    prep_data = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]

    assert prep_data["isTrackSet"] is False
    assert prep_data["targetTrack"] is None
    assert prep_data["isLevelSet"] is False
    assert prep_data["experienceLevel"] is None
    assert prep_data["summary"]["completionPct"] == 0
    assert prep_data["summary"]["completedCount"] == 0
    assert all(t["status"] == "not_started" for t in prep_data["topics"])


def test_status_persistence_ownership_and_relogin(isolated_sqlite_client):
    user_a, headers_a = _register_and_login(
        isolated_sqlite_client, "Student A", "a@example.com", "Python Developer", "Entry Level"
    )
    _, headers_b = _register_and_login(
        isolated_sqlite_client, "Student B", "b@example.com", "Python Developer", "Entry Level"
    )

    # Mark one topic in_progress and one completed for Student A
    res1 = isolated_sqlite_client.put(
        "/api/preparation/topics/prog-python-core",
        headers=headers_a,
        json={"status": "in_progress"},
    )
    assert res1.status_code == 200
    assert res1.json()["preparation"]["recommendedNext"]["id"] == "prog-python-core"

    res2 = isolated_sqlite_client.put(
        "/api/preparation/topics/fund-cs-basics",
        headers=headers_a,
        json={"status": "completed"},
    )
    assert res2.status_code == 200
    prep_a = res2.json()["preparation"]
    assert prep_a["summary"]["completedCount"] == 1
    assert prep_a["summary"]["inProgressCount"] == 1
    assert prep_a["summary"]["completionPct"] > 0

    # Student B must remain completely isolated with zero completed topics
    prep_b = isolated_sqlite_client.get("/api/preparation", headers=headers_b).json()["preparation"]
    assert prep_b["summary"]["completedCount"] == 0
    assert prep_b["summary"]["inProgressCount"] == 0

    # Re-login as Student A verifies cross-session / cross-device DB persistence
    login_a = isolated_sqlite_client.post(
        "/api/auth/login",
        json={"email": "a@example.com", "password": "Password123!"},
    )
    assert login_a.status_code == 200
    fresh_headers_a = {"Authorization": f"Bearer {login_a.json()['access_token']}"}

    reloaded_a = isolated_sqlite_client.get("/api/preparation", headers=fresh_headers_a).json()["preparation"]
    status_map = {t["id"]: t["status"] for t in reloaded_a["topics"]}
    assert status_map["fund-cs-basics"] == "completed"
    assert status_map["prog-python-core"] == "in_progress"

    summary_a = isolated_sqlite_client.get("/api/preparation/summary", headers=fresh_headers_a).json()["summary"]
    assert summary_a["metrics"]["completedCount"] == 1
    assert summary_a["recommendedNext"]["id"] == "prog-python-core"


def test_invalid_preparation_inputs_rejected(isolated_sqlite_client):
    _, headers = _register_and_login(
        isolated_sqlite_client, "Test Input", "input@example.com", "Software Developer", "Mid Level"
    )

    bad_status = isolated_sqlite_client.put(
        "/api/preparation/topics/dsa-arrays-hashing",
        headers=headers,
        json={"status": "done"},
    )
    assert bad_status.status_code == 400

    bad_topic = isolated_sqlite_client.put(
        "/api/preparation/topics/nonexistent-fake-topic-123",
        headers=headers,
        json={"status": "completed"},
    )
    assert bad_topic.status_code == 400

    # Must stay clean after failed updates
    prep_after = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]
    assert prep_after["summary"]["completedCount"] == 0


def test_track_change_reconciles_common_topics_and_preserves_offtrack_history(isolated_sqlite_client):
    user, headers = _register_and_login(
        isolated_sqlite_client, "Track Switcher", "switch@example.com", "Python Developer", "Entry Level"
    )

    # Complete one shared topic (db-sql-modeling) and one Python-only topic (prog-python-core)
    assert isolated_sqlite_client.put(
        "/api/preparation/topics/db-sql-modeling",
        headers=headers,
        json={"status": "completed"},
    ).status_code == 200
    assert isolated_sqlite_client.put(
        "/api/preparation/topics/prog-python-core",
        headers=headers,
        json={"status": "completed"},
    ).status_code == 200

    # Switch profile target track to Data Analyst
    upd = isolated_sqlite_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"targetRole": "Data Analyst", "level": "Mid Level"},
    )
    assert upd.status_code == 200

    analyst_prep = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]
    assert analyst_prep["targetTrack"] == "Data Analyst"
    analyst_status = {t["id"]: t["status"] for t in analyst_prep["topics"]}

    # Shared topic remains completed; new Data Analyst topics start not_started
    assert analyst_status["db-sql-modeling"] == "completed"
    assert analyst_status["fund-stats-kpi"] == "not_started"
    assert analyst_status["db-sql-analytics"] == "not_started"

    # Python-specific completed topic stays preserved transparently
    preserved_ids = {p["topicId"]: p for p in analyst_prep["preservedOtherProgress"]}
    assert "prog-python-core" in preserved_ids
    assert preserved_ids["prog-python-core"]["status"] == "completed"
    assert preserved_ids["prog-python-core"]["trackSnapshot"] == "Python Developer"

    # Switching back to Python Developer restores prog-python-core cleanly into active roadmap
    assert isolated_sqlite_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"targetRole": "Python Developer"},
    ).status_code == 200
    restored_prep = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]
    restored_status = {t["id"]: t["status"] for t in restored_prep["topics"]}
    assert restored_status["prog-python-core"] == "completed"
    assert restored_status["db-sql-modeling"] == "completed"


def test_mysql_and_sqlite_migration_definitions_aligned():
    db_src = open(os.path.join(os.path.dirname(__file__), "..", "database.py"), encoding="utf-8").read()
    mig_src = open(os.path.join(os.path.dirname(__file__), "..", "migrate_to_mysql.py"), encoding="utf-8").read()

    assert "CREATE TABLE IF NOT EXISTS preparation_progress" in db_src
    assert "uq_prep_user_topic" in db_src
    assert "CREATE TABLE IF NOT EXISTS preparation_progress" in mig_src
    assert "uq_prep_user_topic" in mig_src
    assert "DELETE FROM preparation_progress WHERE user_id = ?" in db_src


def test_switching_between_two_custom_tracks_isolates_progress(isolated_sqlite_client):
    user, headers = _register_and_login(
        isolated_sqlite_client, "Custom Switcher", "cswitch@example.com", "Rust Systems Engineer", "Senior Level"
    )
    rust_prep = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]
    rust_custom_topic = next(t for t in rust_prep["topics"] if t["id"].startswith("custom-"))

    assert isolated_sqlite_client.put(
        f"/api/preparation/topics/{rust_custom_topic['id']}",
        headers=headers,
        json={"status": "completed"},
    ).status_code == 200

    # Switch to a different custom track; Rust progress must not leak as completed onto Kubernetes
    assert isolated_sqlite_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"targetRole": "Kubernetes SRE"},
    ).status_code == 200

    k8s_prep = isolated_sqlite_client.get("/api/preparation", headers=headers).json()["preparation"]
    k8s_custom_topics = [t for t in k8s_prep["topics"] if t["id"].startswith("custom-")]
    assert len(k8s_custom_topics) == 3
    assert all(t["status"] == "not_started" for t in k8s_custom_topics)

    preserved_ids = {p["topicId"]: p for p in k8s_prep["preservedOtherProgress"]}
    assert rust_custom_topic["id"] in preserved_ids
    assert preserved_ids[rust_custom_topic["id"]]["title"] == rust_custom_topic["title"]


def test_preparation_roadmap_interview_history_personalization_and_stage():
    import preparation_roadmap as prep_roadmap
    user = {"id": "u-hist", "target_role": "Software Developer", "level": "Fresher"}

    # No-history starter roadmap
    starter = prep_roadmap.build_preparation_roadmap(user, [], interviews=[])
    assert starter["summary"]["preparationStage"] == "Not Started"
    assert starter["summary"]["highPriorityPendingCount"] > 0
    assert starter["interviewHistory"]["personalized"] is False
    assert all(t["performanceSignal"] == "neutral" for t in starter["topics"])

    # Weak completed non-demo interviews elevate topics to High priority + weakness signal
    weak_interviews = [
        {"id": "iv-1", "overall_score": 55, "role": "Software Developer", "is_demo": False},
        {"id": "iv-2", "overall_score": 62, "role": "Software Developer", "is_demo": False},
    ]
    weak_roadmap = prep_roadmap.build_preparation_roadmap(user, [], interviews=weak_interviews)
    assert weak_roadmap["interviewHistory"]["personalized"] is True
    assert weak_roadmap["interviewHistory"]["completedCount"] == 2
    assert any(t["performanceSignal"] == "weakness" and t["priority"] == "High" for t in weak_roadmap["topics"])

    # Strong completed non-demo interviews mark Core Technical / Behavioral as relative strength without auto-completing
    strong_interviews = [
        {"id": "iv-3", "overall_score": 85, "role": "Software Developer", "is_demo": False},
        {"id": "iv-4", "overall_score": 90, "role": "Software Developer", "is_demo": False},
    ]
    strong_roadmap = prep_roadmap.build_preparation_roadmap(user, [], interviews=strong_interviews)
    assert any(t["performanceSignal"] == "strength" for t in strong_roadmap["topics"])
    assert all(t["status"] == "not_started" for t in strong_roadmap["topics"])
