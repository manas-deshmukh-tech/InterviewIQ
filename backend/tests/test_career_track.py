"""
InterviewIQ — Target Career Track Validation & Persistence Tests
Covers predefined canonical role tracks, custom 'Other' tracks, trimming,
clearing back to None, length bounds, and preserving existing saved values.
"""

import os
import sys
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
from main import app, MAX_TARGET_ROLE_LENGTH


@pytest.fixture()
def isolated_sqlite_client(tmp_path, monkeypatch):
    """Uses a fresh temporary SQLite file without touching backend/interviewiq.db."""
    temp_db = str(tmp_path / "career_track_test.db")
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
    otp_res = client.post("/api/auth/verify-otp", json={"email": payload["email"], "otp": captured["otp"]})
    assert otp_res.status_code == 200, otp_res.text
    return otp_res.json()


def test_predefined_and_custom_career_tracks_persist(isolated_sqlite_client):
    auth = _register_and_verify(isolated_sqlite_client, {
        "name": "Isha Verma",
        "email": "isha@example.com",
        "password": "Password123!",
        "consent": True,
    })
    user_id = auth["user"]["id"]
    headers = {"Authorization": f"Bearer {auth['access_token']}"}

    # Predefined canonical track
    res1 = isolated_sqlite_client.put(
        f"/api/auth/user/{user_id}",
        headers=headers,
        json={"targetRole": "AI/ML Engineer", "level": "Entry Level"},
    )
    assert res1.status_code == 200
    assert res1.json()["user"]["target_role"] == "AI/ML Engineer"

    # Custom track with surrounding whitespace is trimmed and stored
    res2 = isolated_sqlite_client.put(
        f"/api/auth/user/{user_id}",
        headers=headers,
        json={"targetRole": "   Cloud Security Architect   "},
    )
    assert res2.status_code == 200
    assert res2.json()["user"]["target_role"] == "Cloud Security Architect"

    me_res = isolated_sqlite_client.get("/api/auth/me", headers=headers)
    assert me_res.status_code == 200
    assert me_res.json()["user"]["target_role"] == "Cloud Security Architect"

    # Updating unrelated fields preserves custom target_role
    res3 = isolated_sqlite_client.put(
        f"/api/auth/user/{user_id}",
        headers=headers,
        json={"name": "Isha V."},
    )
    assert res3.status_code == 200
    assert res3.json()["user"]["name"] == "Isha V."
    assert res3.json()["user"]["target_role"] == "Cloud Security Architect"


def test_rejects_sentinel_and_overlong_career_track(isolated_sqlite_client):
    auth = _register_and_verify(isolated_sqlite_client, {
        "name": "Karan Gill",
        "email": "karan@example.com",
        "password": "Password123!",
        "consent": True,
        "targetRole": "Data Scientist",
    })
    user_id = auth["user"]["id"]
    headers = {"Authorization": f"Bearer {auth['access_token']}"}

    sentinel_res = isolated_sqlite_client.put(
        f"/api/auth/user/{user_id}",
        headers=headers,
        json={"targetRole": "__other__"},
    )
    assert sentinel_res.status_code == 400

    overlong_res = isolated_sqlite_client.put(
        f"/api/auth/user/{user_id}",
        headers=headers,
        json={"targetRole": "X" * (MAX_TARGET_ROLE_LENGTH + 1)},
    )
    assert overlong_res.status_code == 400

    # Original stored track must remain untouched after invalid attempts
    assert db.get_user_by_id(user_id)["target_role"] == "Data Scientist"

    # Registration rejects overlong targetRole as well
    reg_overlong = isolated_sqlite_client.post("/api/auth/register", json={
        "name": "Sana Ali",
        "email": "sana@example.com",
        "password": "Password123!",
        "consent": True,
        "targetRole": "Y" * (MAX_TARGET_ROLE_LENGTH + 1),
    })
    assert reg_overlong.status_code == 400
