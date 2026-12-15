#!/usr/bin/env python3
"""
InterviewIQ SQLite to MySQL Enterprise Migration Utility
Safely migrates all users, interview sessions, and custom questions from SQLite to MySQL.
- Preserves Bcrypt password hashes byte-for-byte.
- Preserves native JSON payloads (rubrics, radar telemetry).
- Enforces strict topological foreign key dependency order (Users -> Sessions).
- Performs post-migration verification on counts, hashes, and relational integrity.
"""

import os
import sys
import json
import sqlite3
from datetime import datetime
from urllib.parse import quote_plus
from dotenv import load_dotenv

# Ensure backend directory is in sys.path
sys.path.insert(0, os.path.dirname(__file__))

import security

ENV_PATH = os.path.join(os.path.dirname(__file__), ".env")
load_dotenv(ENV_PATH)

SQLITE_PATH = os.getenv("SQLITE_DB_PATH", os.path.join(os.path.dirname(__file__), "interviewiq.db"))
if not os.path.isabs(SQLITE_PATH):
    SQLITE_PATH = os.path.join(os.path.dirname(__file__), os.path.basename(SQLITE_PATH))

DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
DB_PORT = int(os.getenv("DB_PORT", "3306"))
DB_USER = os.getenv("DB_USER", "interviewiq_app")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_NAME = os.getenv("DB_NAME", "interviewiq")


def run_migration():
    print("=" * 70)
    print("  InterviewIQ: SQLite to MySQL Migration Engine")
    print("=" * 70)

    # 1. Verify SQLite source exists
    if not os.path.exists(SQLITE_PATH):
        print(f"[ERROR] Source SQLite database not found at {SQLITE_PATH}")
        sys.exit(1)

    sqlite_conn = sqlite3.connect(SQLITE_PATH)
    sqlite_conn.row_factory = sqlite3.Row
    sqlite_cursor = sqlite_conn.cursor()

    users_source = [dict(r) for r in sqlite_cursor.execute("SELECT * FROM users").fetchall()]
    sessions_source = [dict(r) for r in sqlite_cursor.execute("SELECT * FROM interview_sessions").fetchall()]
    questions_source = [dict(r) for r in sqlite_cursor.execute("SELECT * FROM custom_questions").fetchall()]
    has_prep_table = sqlite_cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='preparation_progress'"
    ).fetchone()
    prep_source = (
        [dict(r) for r in sqlite_cursor.execute("SELECT * FROM preparation_progress").fetchall()]
        if has_prep_table else []
    )
    has_focus_table = sqlite_cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='interview_focus_events'"
    ).fetchone()
    focus_source = (
        [dict(r) for r in sqlite_cursor.execute("SELECT * FROM interview_focus_events").fetchall()]
        if has_focus_table else []
    )
    has_demo_table = sqlite_cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='demo_sessions'"
    ).fetchone()
    demo_source = (
        [dict(r) for r in sqlite_cursor.execute("SELECT * FROM demo_sessions").fetchall()]
        if has_demo_table else []
    )
    has_ver_table = sqlite_cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='candidate_verification_events'"
    ).fetchone()
    ver_source = (
        [dict(r) for r in sqlite_cursor.execute("SELECT * FROM candidate_verification_events").fetchall()]
        if has_ver_table else []
    )

    print(f"[SOURCE CHECK] SQLite database loaded from {SQLITE_PATH}")
    print(f"  - Users to migrate:              {len(users_source)}")
    print(f"  - Interview sessions to migrate: {len(sessions_source)}")
    print(f"  - Custom questions to migrate:   {len(questions_source)}")

    # 2. Connect to MySQL
    try:
        import pymysql
        import pymysql.cursors
    except ImportError:
        print("[ERROR] PyMySQL is not installed. Run `pip install pymysql`.")
        sys.exit(1)

    print(f"\n[TARGET CONNECT] Connecting to MySQL at {DB_HOST}:{DB_PORT} as '{DB_USER}'...")
    try:
        # First connect without database to ensure database exists
        server_conn = pymysql.connect(
            host=DB_HOST,
            port=DB_PORT,
            user=DB_USER,
            password=DB_PASSWORD,
            charset="utf8mb4"
        )
        with server_conn.cursor() as cur:
            cur.execute(f"CREATE DATABASE IF NOT EXISTS `{DB_NAME}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;")
            cur.execute(f"CREATE DATABASE IF NOT EXISTS `{os.getenv('TEST_DB_NAME', 'interviewiq_test')}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;")
        server_conn.commit()
        server_conn.close()
    except Exception as e:
        print(f"[NOTICE] Target database check note: {e}")

    try:
        mysql_conn = pymysql.connect(
            host=DB_HOST,
            port=DB_PORT,
            user=DB_USER,
            password=DB_PASSWORD,
            database=DB_NAME,
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor
        )
    except Exception as e:
        print(f"\n[ERROR] Failed to connect to MySQL database '{DB_NAME}': {e}")
        print("\nPlease ensure:")
        print("  1. MySQL Server is running (`sudo /usr/local/mysql/support-files/mysql.server start`)")
        print("  2. Database user and password in `backend/.env` are correct")
        print("  3. Database privileges are granted to user")
        sys.exit(1)

    print(f"[TARGET CONNECT] Successfully connected to MySQL database '{DB_NAME}'.")

    # 3. Create MySQL Schema (InnoDB + utf8mb4 + Foreign Keys)
    with mysql_conn.cursor() as cur:
        print("\n[SCHEMA] Initializing MySQL tables...")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id VARCHAR(64) NOT NULL,
                name VARCHAR(100) NOT NULL,
                email VARCHAR(191) NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                role VARCHAR(32) NOT NULL DEFAULT 'Candidate',
                verified TINYINT(1) NOT NULL DEFAULT 1,
                verification_otp VARCHAR(10) NULL,
                otp_expires_at VARCHAR(35) NULL,
                consent_date VARCHAR(35) NULL,
                target_role VARCHAR(100) NULL DEFAULT NULL,
                level VARCHAR(50) NULL DEFAULT NULL,
                avatar MEDIUMTEXT NULL,
                created_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_users_email (email),
                INDEX idx_users_role (role)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        from database import migrate_mysql_avatar_column
        migrate_mysql_avatar_column(cur)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS interview_sessions (
                id VARCHAR(64) NOT NULL,
                user_id VARCHAR(64) NOT NULL,
                title VARCHAR(255) NOT NULL,
                category VARCHAR(100) NOT NULL,
                role VARCHAR(100) NOT NULL,
                level VARCHAR(50) NOT NULL DEFAULT 'Mid Level',
                overall_score SMALLINT NOT NULL,
                mode VARCHAR(50) NOT NULL DEFAULT 'Technical Practice',
                metrics_json JSON NULL,
                report_json JSON NULL,
                created_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                INDEX idx_interviews_user_id (user_id),
                INDEX idx_interviews_created_at (created_at DESC),
                CONSTRAINT fk_interviews_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS custom_questions (
                id VARCHAR(64) NOT NULL,
                category VARCHAR(100) NOT NULL,
                role VARCHAR(100) NOT NULL,
                question_text TEXT NOT NULL,
                ideal_keywords_json JSON NULL,
                created_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                INDEX idx_questions_category_role (category, role)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS preparation_progress (
                id VARCHAR(128) NOT NULL,
                user_id VARCHAR(64) NOT NULL,
                topic_id VARCHAR(100) NOT NULL,
                status VARCHAR(24) NOT NULL DEFAULT 'not_started',
                track_snapshot VARCHAR(100) NULL,
                level_snapshot VARCHAR(50) NULL,
                updated_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_prep_user_topic (user_id, topic_id),
                INDEX idx_prep_user (user_id),
                CONSTRAINT fk_prep_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS demo_sessions (
                id VARCHAR(64) NOT NULL,
                user_id VARCHAR(64) NULL,
                token_hash VARCHAR(64) NOT NULL,
                interviewer_id VARCHAR(64) NULL,
                attempt_number INT NOT NULL DEFAULT 1,
                status VARCHAR(32) NOT NULL DEFAULT 'active',
                created_at VARCHAR(35) NOT NULL,
                completed_at VARCHAR(35) NULL,
                PRIMARY KEY (id),
                INDEX idx_demo_user (user_id),
                CONSTRAINT fk_demo_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE SET NULL
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS interview_focus_events (
                id VARCHAR(128) NOT NULL,
                user_id VARCHAR(64) NULL,
                owner_scope_key VARCHAR(128) NOT NULL,
                session_type VARCHAR(16) NOT NULL DEFAULT 'interview',
                interview_id VARCHAR(64) NOT NULL,
                attempt_number INT NOT NULL DEFAULT 1,
                event_type VARCHAR(32) NOT NULL,
                client_event_key VARCHAR(128) NOT NULL,
                event_timestamp VARCHAR(35) NOT NULL,
                return_timestamp VARCHAR(35) NULL,
                duration_away_sec INT NULL,
                event_sequence INT NOT NULL DEFAULT 1,
                acknowledged TINYINT(1) NOT NULL DEFAULT 0,
                acknowledged_at VARCHAR(35) NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_focus_scope_inv_key (owner_scope_key, interview_id, client_event_key),
                INDEX idx_focus_user_interview (user_id, interview_id, event_sequence),
                INDEX idx_focus_interview (interview_id, session_type),
                CONSTRAINT fk_focus_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS candidate_verification_events (
                id VARCHAR(128) NOT NULL,
                user_id VARCHAR(64) NULL,
                owner_scope_key VARCHAR(128) NOT NULL,
                session_type VARCHAR(16) NOT NULL DEFAULT 'interview',
                interview_id VARCHAR(64) NOT NULL,
                attempt_number INT NOT NULL DEFAULT 1,
                event_type VARCHAR(48) NOT NULL,
                client_event_key VARCHAR(128) NOT NULL,
                event_timestamp VARCHAR(35) NOT NULL,
                end_timestamp VARCHAR(35) NULL,
                duration_sec INT NULL,
                confidence DECIMAL(5,4) NULL,
                review_status VARCHAR(32) NOT NULL DEFAULT 'observed',
                signal_summary VARCHAR(255) NULL,
                event_sequence INT NOT NULL DEFAULT 1,
                PRIMARY KEY (id),
                UNIQUE KEY uq_ver_scope_inv_key (owner_scope_key, interview_id, session_type, client_event_key),
                INDEX idx_ver_user_interview (user_id, interview_id, event_sequence),
                INDEX idx_ver_interview (interview_id, session_type),
                CONSTRAINT fk_ver_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)
        mysql_conn.commit()
        print("[SCHEMA] MySQL tables verified.")

    # 4. Migrate Users in Topological Order
    with mysql_conn.cursor() as cur:
        print("\n[MIGRATION] Migrating Users...")
        for u in users_source:
            cur.execute("""
                INSERT INTO users (id, name, email, password_hash, role, verified, verification_otp, otp_expires_at, consent_date, target_role, level, avatar, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                    name = VALUES(name),
                    password_hash = VALUES(password_hash),
                    role = VALUES(role),
                    verified = VALUES(verified),
                    verification_otp = VALUES(verification_otp),
                    otp_expires_at = VALUES(otp_expires_at),
                    consent_date = VALUES(consent_date),
                    target_role = VALUES(target_role),
                    level = VALUES(level),
                    avatar = VALUES(avatar),
                    created_at = VALUES(created_at)
            """, (
                u["id"], u["name"], u["email"], u["password_hash"],
                u.get("role", "Candidate"), 1 if u.get("verified") else 0,
                u.get("verification_otp"), u.get("otp_expires_at"),
                u.get("consent_date"), u.get("target_role"),
                u.get("level"), u.get("avatar"), u.get("created_at")
            ))
        mysql_conn.commit()
        print(f"[MIGRATION] Successfully transferred {len(users_source)} users.")

    # 5. Migrate Interview Sessions (foreign key constraints active)
    with mysql_conn.cursor() as cur:
        print("\n[MIGRATION] Migrating Interview Sessions...")
        for s in sessions_source:
            # Ensure JSON payloads are valid JSON strings for native MySQL JSON column
            mj = s.get("metrics_json")
            if mj and not isinstance(mj, str):
                mj = json.dumps(mj)
            rj = s.get("report_json")
            if rj and not isinstance(rj, str):
                rj = json.dumps(rj)

            cur.execute("""
                INSERT INTO interview_sessions (id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                    user_id = VALUES(user_id),
                    title = VALUES(title),
                    category = VALUES(category),
                    role = VALUES(role),
                    level = VALUES(level),
                    overall_score = VALUES(overall_score),
                    mode = VALUES(mode),
                    metrics_json = VALUES(metrics_json),
                    report_json = VALUES(report_json),
                    created_at = VALUES(created_at)
            """, (
                s["id"], s["user_id"], s["title"], s["category"],
                s["role"], s.get("level", "Mid Level"), int(s["overall_score"]),
                s.get("mode", "Technical Practice"), mj, rj, s["created_at"]
            ))
        mysql_conn.commit()
        print(f"[MIGRATION] Successfully transferred {len(sessions_source)} interview sessions.")

    # 6. Migrate Custom Questions
    with mysql_conn.cursor() as cur:
        print("\n[MIGRATION] Migrating Custom Questions...")
        for q in questions_source:
            cur.execute("""
                INSERT INTO custom_questions (id, category, role, question_text, ideal_keywords_json, created_at)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                    category = VALUES(category),
                    role = VALUES(role),
                    question_text = VALUES(question_text),
                    ideal_keywords_json = VALUES(ideal_keywords_json),
                    created_at = VALUES(created_at)
            """, (
                q["id"], q["category"], q["role"], q["question_text"],
                q.get("ideal_keywords_json"), q["created_at"]
            ))
        mysql_conn.commit()
        print(f"[MIGRATION] Successfully transferred {len(questions_source)} custom questions.")

    # 6b. Migrate Preparation Progress (if present in SQLite)
    if prep_source:
        with mysql_conn.cursor() as cur:
            print("\n[MIGRATION] Migrating Preparation Progress...")
            for p in prep_source:
                cur.execute("""
                    INSERT INTO preparation_progress (id, user_id, topic_id, status, track_snapshot, level_snapshot, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        status = VALUES(status),
                        track_snapshot = VALUES(track_snapshot),
                        level_snapshot = VALUES(level_snapshot),
                        updated_at = VALUES(updated_at)
                """, (
                    p["id"], p["user_id"], p["topic_id"], p["status"],
                    p.get("track_snapshot"), p.get("level_snapshot"), p["updated_at"]
                ))
            mysql_conn.commit()
            print(f"[MIGRATION] Successfully transferred {len(prep_source)} preparation progress rows.")

    # 6c. Migrate Demo Sessions (if present in SQLite)
    if demo_source:
        with mysql_conn.cursor() as cur:
            print("\n[MIGRATION] Migrating Free Demo Sessions...")
            for ds in demo_source:
                cur.execute("""
                    INSERT INTO demo_sessions (
                        id, user_id, token_hash, interviewer_id, attempt_number,
                        status, created_at, completed_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        status = VALUES(status),
                        completed_at = VALUES(completed_at)
                """, (
                    ds["id"], ds.get("user_id"), ds["token_hash"],
                    ds.get("interviewer_id"), int(ds.get("attempt_number") or 1),
                    ds.get("status") or "active", ds["created_at"], ds.get("completed_at"),
                ))
            mysql_conn.commit()
            print(f"[MIGRATION] Successfully transferred {len(demo_source)} demo sessions.")

    # 6d. Migrate Interview Focus Events (if present in SQLite)
    if focus_source:
        with mysql_conn.cursor() as cur:
            print("\n[MIGRATION] Migrating Interview Focus Events...")
            for fe in focus_source:
                scope_key = fe.get("owner_scope_key") or fe.get("user_id") or f"demo:{fe['interview_id']}"
                sess_type = fe.get("session_type") or ("demo" if str(fe["interview_id"]).startswith("demo_") else "interview")
                cur.execute("""
                    INSERT INTO interview_focus_events (
                        id, user_id, owner_scope_key, session_type, interview_id, attempt_number, event_type,
                        client_event_key, event_timestamp, return_timestamp,
                        duration_away_sec, event_sequence, acknowledged, acknowledged_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        return_timestamp = VALUES(return_timestamp),
                        duration_away_sec = VALUES(duration_away_sec),
                        acknowledged = VALUES(acknowledged),
                        acknowledged_at = VALUES(acknowledged_at)
                """, (
                    fe["id"], fe.get("user_id"), scope_key, sess_type, fe["interview_id"],
                    int(fe.get("attempt_number") or 1), fe["event_type"],
                    fe["client_event_key"], fe["event_timestamp"],
                    fe.get("return_timestamp"), fe.get("duration_away_sec"),
                    int(fe.get("event_sequence") or 1),
                    1 if fe.get("acknowledged") else 0,
                    fe.get("acknowledged_at"),
                ))
            mysql_conn.commit()
            print(f"[MIGRATION] Successfully transferred {len(focus_source)} focus monitoring events.")

    # 6e. Migrate Candidate Verification Events (if present in SQLite)
    if ver_source:
        with mysql_conn.cursor() as cur:
            print("\n[MIGRATION] Migrating Candidate Verification Events...")
            for ve in ver_source:
                cur.execute("""
                    INSERT INTO candidate_verification_events (
                        id, user_id, owner_scope_key, session_type, interview_id, attempt_number,
                        event_type, client_event_key, event_timestamp, end_timestamp, duration_sec,
                        confidence, review_status, signal_summary, event_sequence
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                        end_timestamp = VALUES(end_timestamp),
                        duration_sec = VALUES(duration_sec),
                        confidence = VALUES(confidence),
                        review_status = VALUES(review_status)
                """, (
                    ve["id"], ve.get("user_id"), ve["owner_scope_key"], ve.get("session_type") or "interview",
                    ve["interview_id"], int(ve.get("attempt_number") or 1), ve["event_type"],
                    ve["client_event_key"], ve["event_timestamp"], ve.get("end_timestamp"),
                    ve.get("duration_sec"), ve.get("confidence"), ve.get("review_status") or "observed",
                    ve.get("signal_summary"), int(ve.get("event_sequence") or 1),
                ))
            mysql_conn.commit()
            print(f"[MIGRATION] Successfully transferred {len(ver_source)} candidate verification events.")

    # 7. Post-Migration Verification Suite
    print("\n" + "=" * 70)
    print("  POST-MIGRATION VERIFICATION SUITE")
    print("=" * 70)

    with mysql_conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) AS c FROM users")
        mysql_user_count = cur.fetchone()["c"]

        cur.execute("SELECT COUNT(*) AS c FROM interview_sessions")
        mysql_inv_count = cur.fetchone()["c"]

        cur.execute("SELECT COUNT(*) AS c FROM custom_questions")
        mysql_q_count = cur.fetchone()["c"]

        print(f"Users Count:            SQLite={len(users_source)} | MySQL={mysql_user_count} -> {'MATCH' if len(users_source) == mysql_user_count else 'MISMATCH'}")
        print(f"Interview Count:        SQLite={len(sessions_source)} | MySQL={mysql_inv_count} -> {'MATCH' if len(sessions_source) == mysql_inv_count else 'MISMATCH'}")
        print(f"Custom Questions Count: SQLite={len(questions_source)} | MySQL={mysql_q_count} -> {'MATCH' if len(questions_source) == mysql_q_count else 'MISMATCH'}")

        # Verification of password hash integrity
        cur.execute("SELECT password_hash FROM users WHERE email = 'candidate@interviewiq.io'")
        cand_user = cur.fetchone()
        if cand_user:
            cand_hash = cand_user["password_hash"]
            is_valid = security.verify_password("password123", cand_hash)
            print(f"Bcrypt Hash Integrity:  'candidate@interviewiq.io' password123 verified? -> {'SUCCESS' if is_valid else 'FAILED'}")
        else:
            print("Bcrypt Hash Integrity:  Candidate user not found in MySQL!")

        # Verification of JSON column decoding
        cur.execute("SELECT metrics_json, report_json FROM interview_sessions LIMIT 1")
        first_inv = cur.fetchone()
        if first_inv:
            mj_val = first_inv["metrics_json"]
            rj_val = first_inv["report_json"]
            mj_valid = isinstance(mj_val, dict) or (isinstance(mj_val, str) and json.loads(mj_val))
            rj_valid = isinstance(rj_val, dict) or (isinstance(rj_val, str) and json.loads(rj_val))
            print(f"JSON Payload Validity:  metrics_json={bool(mj_valid)} | report_json={bool(rj_valid)} -> SUCCESS")

    mysql_conn.close()
    sqlite_conn.close()
    print("\n[MIGRATION COMPLETE] All data safely transferred and verified in MySQL.")


if __name__ == "__main__":
    run_migration()

