"""
InterviewIQ — Avatar Storage, Upload Validation & MySQL Migration Test Suite
"""

import base64
import os
import sys
from pathlib import Path
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database as db
from main import app


@pytest.fixture()
def isolated_avatar_client(tmp_path, monkeypatch):
    temp_db = str(tmp_path / "avatar_storage_test.db")
    monkeypatch.setattr(db, "ACTIVE_ENGINE", "sqlite")
    monkeypatch.setattr(db, "SQLITE_PATH", temp_db)
    db.init_db()
    with TestClient(app) as client:
        yield client


def _create_verified_candidate(client, email: str, name: str = "Avatar Candidate"):
    captured = {}

    def fake_send_otp(recipient_email: str, otp: str, user_name: str = ""):
        captured["otp"] = otp
        return True

    with patch("email_service.send_otp_email", side_effect=fake_send_otp):
        reg = client.post("/api/auth/register", json={
            "name": name,
            "email": email,
            "password": "Password123!",
            "consent": True,
        })
    assert reg.status_code == 201, reg.text
    ver = client.post("/api/auth/verify-otp", json={"email": email, "otp": captured["otp"]})
    assert ver.status_code == 200, ver.text
    data = ver.json()
    return data["user"], {"Authorization": f"Bearer {data['access_token']}"}


def test_mysql_schema_and_migration_script_use_mediumtext():
    db_src = Path(__file__).resolve().parents[1].joinpath("database.py").read_text(encoding="utf-8")
    mig_src = Path(__file__).resolve().parents[1].joinpath("migrate_to_mysql.py").read_text(encoding="utf-8")

    assert "avatar MEDIUMTEXT NULL" in db_src
    assert "avatar VARCHAR(500)" not in db_src
    assert "avatar MEDIUMTEXT NULL" in mig_src
    assert "avatar VARCHAR(500)" not in mig_src
    assert "migrate_mysql_avatar_column" in mig_src


def test_migrate_mysql_avatar_column_widens_legacy_types_safely_and_is_idempotent():
    class FakeCursor:
        def __init__(self, initial_type: str, stored_avatars: dict):
            self.col_type = initial_type
            self.stored_avatars = stored_avatars
            self.executed = []
            self._last_row = None

        def execute(self, sql, params=None):
            self.executed.append(sql)
            upper = sql.upper()
            assert "DROP TABLE" not in upper
            assert "DELETE FROM" not in upper
            assert "TRUNCATE" not in upper
            if "INFORMATION_SCHEMA.COLUMNS" in upper:
                self._last_row = (self.col_type,)
            elif "ALTER TABLE USERS MODIFY COLUMN AVATAR MEDIUMTEXT NULL" in upper:
                self.col_type = "mediumtext"
                self._last_row = None

        def fetchone(self):
            return self._last_row

    preserved = {
        "usr_1": "https://api.dicebear.com/7.x/initials/svg?seed=Test",
        "usr_2": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
    }

    # Case 1: legacy VARCHAR(500) -> widened to MEDIUMTEXT, existing data preserved
    cur_varchar = FakeCursor("varchar", preserved.copy())
    assert db.migrate_mysql_avatar_column(cur_varchar) is True
    assert cur_varchar.col_type == "mediumtext"
    assert cur_varchar.stored_avatars == preserved

    # Rerun on already-migrated column -> no-op
    assert db.migrate_mysql_avatar_column(cur_varchar) is False

    # Case 2: legacy TEXT (64KB limit) -> widened to MEDIUMTEXT
    cur_text = FakeCursor("text", preserved.copy())
    assert db.migrate_mysql_avatar_column(cur_text) is True
    assert cur_text.col_type == "mediumtext"
    assert cur_text.stored_avatars == preserved


def test_save_and_retrieve_dicebear_and_large_base64_avatar(isolated_avatar_client):
    user, headers = _create_verified_candidate(isolated_avatar_client, "persist_av@example.com")

    # 1. Save a DiceBear initials avatar URL
    dicebear_url = "https://api.dicebear.com/7.x/initials/svg?seed=Avatar%20Candidate&backgroundColor=4f46e5"
    res_url = isolated_avatar_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"avatar": dicebear_url},
    )
    assert res_url.status_code == 200
    assert res_url.json()["user"]["avatar"] == dicebear_url

    # 2. Save PNG, JPEG, and WebP Base64 uploads (including a full 2 MiB boundary upload)
    png_bytes = b"\x89PNG\r\n\x1a\n" + (b"A" * 120_000)
    jpg_bytes = b"\xff\xd8\xff\xe0" + (b"J" * (2 * 1024 * 1024 - 4))  # Exact 2 MiB decoded boundary
    webp_bytes = b"RIFF\x00\x00\x00\x00WEBP" + (b"W" * 1024)

    for mime, payload_bytes in [
        ("image/png", png_bytes),
        ("image/jpeg", jpg_bytes),
        ("image/webp", webp_bytes),
    ]:
        data_uri = f"data:{mime};base64," + base64.b64encode(payload_bytes).decode("ascii")
        res_b64 = isolated_avatar_client.put(
            f"/api/auth/user/{user['id']}",
            headers=headers,
            json={"avatar": data_uri},
        )
        assert res_b64.status_code == 200, f"{mime} upload failed: {res_b64.text}"
        assert res_b64.json()["user"]["avatar"] == data_uri

    # Verify the last saved (WebP) and largest (2 MiB JPEG persisted above) are never truncated
    me_res = isolated_avatar_client.get("/api/auth/me", headers=headers)
    assert me_res.status_code == 200
    expected_webp = "data:image/webp;base64," + base64.b64encode(webp_bytes).decode("ascii")
    assert me_res.json()["user"]["avatar"] == expected_webp

    # 3. Re-save 2 MiB JPEG and verify across /api/auth/me and fresh login without truncation
    data_uri = "data:image/jpeg;base64," + base64.b64encode(jpg_bytes).decode("ascii")
    res_max = isolated_avatar_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"avatar": data_uri},
    )
    assert res_max.status_code == 200

    me_res = isolated_avatar_client.get("/api/auth/me", headers=headers)
    assert me_res.status_code == 200
    assert me_res.json()["user"]["avatar"] == data_uri

    login_res = isolated_avatar_client.post("/api/auth/login", json={
        "email": "persist_av@example.com",
        "password": "Password123!",
    })
    assert login_res.status_code == 200
    assert login_res.json()["user"]["avatar"] == data_uri


def test_reject_oversized_and_invalid_avatar_formats_and_handle_db_errors(isolated_avatar_client, monkeypatch):
    user, headers = _create_verified_candidate(isolated_avatar_client, "validate_av@example.com")
    original_avatar = user["avatar"]

    # 1. Oversized (> 2 MiB decoded) upload rejected cleanly
    oversized_bytes = b"B" * (2 * 1024 * 1024 + 1024)
    oversized_uri = "data:image/jpeg;base64," + base64.b64encode(oversized_bytes).decode("ascii")
    res_big = isolated_avatar_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"avatar": oversized_uri},
    )
    assert res_big.status_code == 400
    assert "2 MB" in res_big.json()["detail"]

    # 2. Invalid MIME / non-image data URIs rejected cleanly
    for bad_avatar in [
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
        "data:application/pdf;base64,JVBERi0xLjQ=",
        "javascript:alert(1)",
    ]:
        res_bad = isolated_avatar_client.put(
            f"/api/auth/user/{user['id']}",
            headers=headers,
            json={"avatar": bad_avatar},
        )
        assert res_bad.status_code == 400

    # Original avatar remains intact after rejected uploads
    me_res = isolated_avatar_client.get("/api/auth/me", headers=headers)
    assert me_res.json()["user"]["avatar"] == original_avatar

    # 3. Database write errors return HTTP 500 cleanly without false success
    def failing_update(_uid, _fields):
        raise RuntimeError("Simulated database error")

    monkeypatch.setattr(db, "update_user", failing_update)
    res_err = isolated_avatar_client.put(
        f"/api/auth/user/{user['id']}",
        headers=headers,
        json={"avatar": "https://api.dicebear.com/7.x/initials/svg?seed=Safe"},
    )
    assert res_err.status_code == 500
    assert "Failed to save profile changes" in res_err.json()["detail"]
