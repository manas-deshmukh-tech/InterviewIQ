import os
import sys
import tempfile
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import database as db
import main
import security as sec


@pytest.fixture
def isolated_client(tmp_path, monkeypatch):
    temp_db = str(tmp_path / "test_p0.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    yield TestClient(main.app)


def _create_verified_user(user_id: str, email: str):
    db.create_user({
        "id": user_id,
        "name": f"User {user_id}",
        "email": email,
        "password_hash": sec.hash_password("StrongPass#2026!"),
        "role": "Candidate",
        "verified": True,
    })
    return sec.create_access_token({"sub": user_id, "role": "Candidate", "email": email})


def test_evaluate_requires_auth_or_valid_demo_session(isolated_client):
    payload = {
        "question": "Explain Python GIL.",
        "answer": "The Global Interpreter Lock synchronizes thread execution in CPython.",
    }

    # 1. Unauthenticated caller without demo headers -> 401
    r_anon = isolated_client.post("/api/evaluate", json=payload)
    assert r_anon.status_code == 401

    # 2. Forged demo headers -> 401/403/404
    r_fake_demo = isolated_client.post(
        "/api/evaluate",
        json=payload,
        headers={"X-Demo-Session-Id": "demo_fake", "X-Demo-Session-Token": "forged_tok"},
    )
    assert r_fake_demo.status_code in (401, 403, 404)

    # 3. Real active demo session -> 200
    demo_res = isolated_client.post("/api/demo/sessions", json={"interviewerId": "vikram", "attemptNumber": 1})
    assert demo_res.status_code == 201
    demo_data = demo_res.json()
    r_valid_demo = isolated_client.post(
        "/api/evaluate",
        json=payload,
        headers={
            "X-Demo-Session-Id": demo_data["demoSessionId"],
            "X-Demo-Session-Token": demo_data["demoToken"],
        },
    )
    assert r_valid_demo.status_code == 200

    # 4. Authenticated JWT user -> 200
    tok = _create_verified_user("u_eval_1", "eval1@example.com")
    r_auth = isolated_client.post(
        "/api/evaluate",
        json=payload,
        headers={"Authorization": f"Bearer {tok}"},
    )
    assert r_auth.status_code == 200


def test_post_interviews_blocks_cross_user_overwrite_idor(isolated_client):
    tok_a = _create_verified_user("u_owner_a", "ownera@example.com")
    tok_b = _create_verified_user("u_attacker_b", "attackerb@example.com")

    r_create = isolated_client.post(
        "/api/interviews",
        json={"id": "inv_shared_target", "role": "Software Developer", "overallScore": 82, "answers": []},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert r_create.status_code == 200

    # User B attempts to overwrite inv_shared_target
    r_overwrite = isolated_client.post(
        "/api/interviews",
        json={"id": "inv_shared_target", "role": "Software Developer", "overallScore": 10, "answers": []},
        headers={"Authorization": f"Bearer {tok_b}"},
    )
    assert r_overwrite.status_code == 403

    # Original record still belongs to User A with score 82
    stored = db.get_interview_by_id("inv_shared_target")
    assert stored["user_id"] == "u_owner_a"
    assert stored["overallScore"] == 82


def test_signup_otp_is_hashed_and_expiry_fails_closed(isolated_client):
    sent_otps = []
    with patch("email_service.send_otp_email", side_effect=lambda *args, **kwargs: sent_otps.append(kwargs.get("otp") or args[1])):
        r_reg = isolated_client.post(
            "/api/auth/register",
            json={
                "name": "OTP User",
                "email": "otpuser@example.com",
                "password": "StrongPass#2026!",
                "consentAccepted": True,
            },
        )
    assert r_reg.status_code == 201
    assert len(sent_otps) == 1
    raw_otp = sent_otps[0]

    # Stored OTP in DB must be hashed, not plaintext
    user_rec = db.get_user_by_email("otpuser@example.com", include_credentials=True)
    assert user_rec["verification_otp"] != raw_otp
    assert sec.verify_hashed_otp(user_rec["verification_otp"], raw_otp) is True

    # Malformed expiry must fail closed (400), never succeed
    db.update_user(user_rec["id"], {"otp_expires_at": "not-a-valid-date"})
    r_bad_exp = isolated_client.post(
        "/api/auth/verify-otp",
        json={"email": "otpuser@example.com", "otp": raw_otp},
    )
    assert r_bad_exp.status_code == 400

    # Valid future expiry succeeds
    future_iso = (datetime.utcnow() + timedelta(minutes=10)).isoformat()
    db.update_user(user_rec["id"], {"otp_expires_at": future_iso})
    r_ok = isolated_client.post(
        "/api/auth/verify-otp",
        json={"email": "otpuser@example.com", "otp": raw_otp},
    )
    assert r_ok.status_code == 200
    assert bool(r_ok.json()["user"]["verified"]) is True


def test_cors_no_wildcard_origin():
    assert "*" not in main.ALLOWED_CORS_ORIGINS
    assert "http://localhost:5173" in main.ALLOWED_CORS_ORIGINS
