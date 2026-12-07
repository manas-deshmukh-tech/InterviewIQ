"""
InterviewIQ — Profile Optional Defaults Test Suite
Verifies that omitted/empty Target Engineering Track and Experience Level
stay None (NULL) in SQLite/API instead of silently defaulting to
'Full Stack Engineer' or 'Mid Level', while seed and explicit values work.
"""

import os
import sys
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
import security as sec
from main import app


@pytest.fixture()
def isolated_sqlite_client(tmp_path, monkeypatch):
    """Uses a fresh temporary SQLite file without touching backend/interviewiq.db."""
    temp_db = str(tmp_path / "profile_defaults_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    with TestClient(app) as client:
        yield client


def _register_and_verify(client, payload):
    captured = {}

    def fake_send_otp_email(recipient_email: str, otp: str, user_name: str = ""):
        captured["otp"] = otp
        return True

    with patch("email_service.send_otp_email", side_effect=fake_send_otp_email):
        reg_res = client.post("/api/auth/register", json=payload)

    assert reg_res.status_code == 201, reg_res.text
    user = reg_res.json()["user"]
    otp_res = client.post("/api/auth/verify-otp", json={"email": payload["email"], "otp": captured["otp"]})
    assert otp_res.status_code == 200, otp_res.text
    return user, otp_res.json()


def test_registration_omitted_track_and_level_store_none(isolated_sqlite_client):
    user, verified = _register_and_verify(isolated_sqlite_client, {
        "name": "Ananya Rao",
        "email": "ananya@example.com",
        "password": "Password123!",
        "consent": True,
    })

    assert user["target_role"] is None
    assert user["level"] is None
    assert verified["user"]["target_role"] is None
    assert verified["user"]["level"] is None

    db_row = db.get_user_by_id(user["id"])
    assert db_row["target_role"] is None
    assert db_row["level"] is None


def test_registration_whitespace_track_and_level_store_none(isolated_sqlite_client):
    user, _ = _register_and_verify(isolated_sqlite_client, {
        "name": "Rohan Mehta",
        "email": "rohan@example.com",
        "password": "Password123!",
        "consent": True,
        "targetRole": "   ",
        "level": "",
    })

    assert user["target_role"] is None
    assert user["level"] is None


def test_registration_explicit_track_and_level_preserved(isolated_sqlite_client):
    user, verified = _register_and_verify(isolated_sqlite_client, {
        "name": "Priya Nair",
        "email": "priya@example.com",
        "password": "Password123!",
        "consent": True,
        "targetRole": "ML Engineer",
        "level": "Senior Level",
    })

    assert user["target_role"] == "ML Engineer"
    assert user["level"] == "Senior Level"
    assert verified["user"]["target_role"] == "ML Engineer"
    assert verified["user"]["level"] == "Senior Level"


def test_login_and_auth_me_preserve_null_profile_fields(isolated_sqlite_client):
    _, _ = _register_and_verify(isolated_sqlite_client, {
        "name": "Kabir Joshi",
        "email": "kabir@example.com",
        "password": "Password123!",
        "consent": True,
    })

    login_res = isolated_sqlite_client.post("/api/auth/login", json={
        "email": "kabir@example.com",
        "password": "Password123!",
    })
    assert login_res.status_code == 200
    login_data = login_res.json()
    assert login_data["user"]["target_role"] is None
    assert login_data["user"]["level"] is None

    me_res = isolated_sqlite_client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {login_data['access_token']}"},
    )
    assert me_res.status_code == 200
    me_user = me_res.json()["user"]
    assert me_user["target_role"] is None
    assert me_user["level"] is None


def test_profile_update_sets_and_clears_track_and_level(isolated_sqlite_client):
    user, verified = _register_and_verify(isolated_sqlite_client, {
        "name": "Neha Shah",
        "email": "neha@example.com",
        "password": "Password123!",
        "consent": True,
    })
    headers = {"Authorization": f"Bearer {verified['access_token']}"}

    set_res = isolated_sqlite_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"targetRole": "Data Engineer", "level": "Entry Level"},
    )
    assert set_res.status_code == 200
    assert set_res.json()["user"]["target_role"] == "Data Engineer"
    assert set_res.json()["user"]["level"] == "Entry Level"

    clear_null_res = isolated_sqlite_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"targetRole": None, "level": ""},
    )
    assert clear_null_res.status_code == 200
    cleared = clear_null_res.json()["user"]
    assert cleared["target_role"] is None
    assert cleared["level"] is None

    db_row = db.get_user_by_id(user["id"])
    assert db_row["target_role"] is None
    assert db_row["level"] is None


def test_seed_accounts_and_existing_explicit_users_preserved(isolated_sqlite_client):
    cand_seed = db.get_user_by_id("usr_cand_1")
    mentor_seed = db.get_user_by_id("usr_mentor_1")
    admin_seed = db.get_user_by_id("usr_admin_1")

    assert cand_seed["target_role"] == "Full Stack Engineer"
    assert cand_seed["level"] == "Mid Level"
    assert mentor_seed["target_role"] == "Lead Architect"
    assert mentor_seed["level"] == "Senior"
    assert admin_seed["target_role"] == "System Director"
    assert admin_seed["level"] == "Staff"

    # Re-running init_db() must never alter existing user records
    db.init_db()
    cand_after = db.get_user_by_id("usr_cand_1")
    assert cand_after["target_role"] == "Full Stack Engineer"
    assert cand_after["level"] == "Mid Level"
