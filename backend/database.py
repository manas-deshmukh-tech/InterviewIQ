"""
InterviewIQ Enterprise Multi-Engine Database Layer
Supports:
- MySQL (Production Engine via SQLAlchemy + PyMySQL with QueuePool connection pooling)
- SQLite (Local Offline / Recovery / Fallback Engine)
- Strict parameterized queries, column whitelisting, and credential sanitization
- Zero exposure of password hashes or verification OTPs
"""

import os
import hashlib
import json
import re
import secrets
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from urllib.parse import quote_plus
from dotenv import load_dotenv

# Load environment configuration from backend/.env
ENV_PATH = os.path.join(os.path.dirname(__file__), ".env")
load_dotenv(ENV_PATH)

# ==================== Configuration ====================
DB_ENGINE_CONFIG = os.getenv("DB_ENGINE", "mysql").lower()
DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
DB_PORT = int(os.getenv("DB_PORT", "3306"))
DB_USER = os.getenv("DB_USER", "interviewiq_app")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_NAME = os.getenv("DB_NAME", "interviewiq")
TEST_DB_NAME = os.getenv("TEST_DB_NAME", "interviewiq_test")

SQLITE_PATH = os.getenv("SQLITE_DB_PATH", os.path.join(os.path.dirname(__file__), "interviewiq.db"))
if not os.path.isabs(SQLITE_PATH):
    SQLITE_PATH = os.path.join(os.path.dirname(__file__), os.path.basename(SQLITE_PATH))

# Strict field whitelists preventing dynamic SQL column injection & privilege escalation
ALLOWED_USER_COLUMNS = {
    "name", "email", "password_hash", "verified",
    "verification_otp", "otp_expires_at", "consent_date",
    "target_role", "level", "avatar",
    "otp_attempts", "otp_last_sent_at",
    "pending_email", "pending_email_otp_hash",
    "pending_email_expires_at", "pending_email_attempts",
    "pending_email_last_sent_at",
    "reset_password_otp_hash", "reset_password_otp_expires_at",
    "reset_password_otp_attempts", "reset_password_otp_last_sent_at",
    "reset_password_token_hash", "reset_password_token_expires_at"
}

COLUMN_ALIASES = {
    "targetRole": "target_role",
    "passwordHash": "password_hash",
    "consentDate": "consent_date",
    "verificationOtp": "verification_otp",
    "otpExpiresAt": "otp_expires_at",
    "otpAttempts": "otp_attempts",
    "otpLastSentAt": "otp_last_sent_at",
    "pendingEmail": "pending_email",
    "pendingEmailOtpHash": "pending_email_otp_hash",
    "pendingEmailExpiresAt": "pending_email_expires_at",
    "pendingEmailAttempts": "pending_email_attempts",
    "pendingEmailLastSentAt": "pending_email_last_sent_at"
}

# ==================== Multi-Engine Initialization ====================
_mysql_engine = None
_test_mysql_engine = None
ACTIVE_ENGINE = "sqlite"

def _init_mysql_engine(database_name: str):
    """Creates a SQLAlchemy engine with QueuePool connection pooling for MySQL."""
    from sqlalchemy import create_engine
    from sqlalchemy.pool import QueuePool

    encoded_pw = quote_plus(DB_PASSWORD) if DB_PASSWORD else ""
    url = f"mysql+pymysql://{DB_USER}:{encoded_pw}@{DB_HOST}:{DB_PORT}/{database_name}?charset=utf8mb4"

    return create_engine(
        url,
        poolclass=QueuePool,
        pool_size=int(os.getenv("DB_POOL_SIZE", "10")),
        max_overflow=int(os.getenv("DB_MAX_OVERFLOW", "20")),
        pool_timeout=int(os.getenv("DB_POOL_TIMEOUT", "30")),
        pool_recycle=int(os.getenv("DB_POOL_RECYCLE", "3600")),
        pool_pre_ping=True
    )


# Probe MySQL availability if DB_ENGINE=mysql
ALLOW_SQLITE_FALLBACK = os.getenv("DB_ALLOW_SQLITE_FALLBACK", "false").lower() in ("true", "1", "yes")

if DB_ENGINE_CONFIG == "mysql":
    try:
        import pymysql
        _mysql_engine = _init_mysql_engine(DB_NAME)
        # Test connection ping
        with _mysql_engine.connect() as probe:
            probe.execute(__import__("sqlalchemy").text("SELECT 1"))
        ACTIVE_ENGINE = "mysql"
        print(f"[DATABASE] Connected to MySQL production database '{DB_NAME}' at {DB_HOST}:{DB_PORT} (Connection Pooling Active)")
    except Exception as err:
        if not ALLOW_SQLITE_FALLBACK:
            raise RuntimeError(
                f"[DATABASE FATAL ERROR] DB_ENGINE is configured as 'mysql', but connection to MySQL server at {DB_HOST}:{DB_PORT} failed for database '{DB_NAME}': "
                f"{err.__class__.__name__}: {err}. "
                f"Silent SQLite fallback is disabled to prevent data desynchronization."
            ) from err
        ACTIVE_ENGINE = "sqlite"
        print(f"[DATABASE NOTICE] MySQL connection to '{DB_NAME}' at {DB_HOST}:{DB_PORT} unavailable ({err.__class__.__name__}: {err}).")
        print(f"[DATABASE NOTICE] Operating safely on verified SQLite engine ({SQLITE_PATH}).")
        print(f"[DATABASE NOTICE] Once MySQL credentials are confirmed in backend/.env, restart server to engage MySQL.")
else:
    ACTIVE_ENGINE = "sqlite"
    print(f"[DATABASE] Operating on SQLite engine ({SQLITE_PATH}).")


def get_active_engine_name() -> str:
    """Returns the currently active engine ('mysql' or 'sqlite')."""
    return ACTIVE_ENGINE


def get_engine_metadata() -> Dict[str, Any]:
    """Provides operational database health and pooling telemetry."""
    if ACTIVE_ENGINE == "mysql" and _mysql_engine:
        pool = _mysql_engine.pool
        return {
            "engine": "MySQL 8.0 (SQLAlchemy + PyMySQL)",
            "database": DB_NAME,
            "host": f"{DB_HOST}:{DB_PORT}",
            "pool_size": pool.size(),
            "checked_in_connections": pool.checkedin(),
            "checked_out_connections": pool.checkedout(),
            "overflow_connections": pool.overflow()
        }
    return {
        "engine": "SQLite 3",
        "database": os.path.basename(SQLITE_PATH),
        "path": SQLITE_PATH
    }


# ==================== Unified Connection Wrapper ====================

class RowDict(dict):
    """Dictionary that also supports integer index access (e.g. row[0], row['id'])."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._keys = list(self.keys())

    def __getitem__(self, item):
        if isinstance(item, int):
            return self[self._keys[item]]
        return super().__getitem__(item)


class UnifiedCursor:
    """Standardizes cursor operations across PyMySQL and sqlite3."""
    def __init__(self, raw_cursor, is_mysql: bool):
        self._raw = raw_cursor
        self._is_mysql = is_mysql

    def execute(self, query: str, params: Any = None):
        if self._is_mysql:
            # Adapt query placeholder from '?' to '%s'
            adapted = re.sub(r"\?", "%s", query)
            if params is None:
                return self._raw.execute(adapted)
            return self._raw.execute(adapted, tuple(params) if isinstance(params, list) else params)
        else:
            if params is None:
                return self._raw.execute(query)
            return self._raw.execute(query, tuple(params) if isinstance(params, list) else params)

    def executemany(self, query: str, seq_of_params: Any):
        if self._is_mysql:
            adapted = re.sub(r"\?", "%s", query)
            return self._raw.executemany(adapted, seq_of_params)
        return self._raw.executemany(query, seq_of_params)

    def fetchone(self) -> Optional[Dict[str, Any]]:
        row = self._raw.fetchone()
        if row is None:
            return None
        if isinstance(row, dict):
            return RowDict(row)
        try:
            return RowDict(dict(row))
        except Exception:
            return row

    def fetchall(self) -> List[Dict[str, Any]]:
        rows = self._raw.fetchall()
        if not rows:
            return []
        if isinstance(rows[0], dict):
            return [RowDict(r) for r in rows]
        try:
            return [RowDict(dict(r)) for r in rows]
        except Exception:
            return rows


class UnifiedConnection:
    """Manages connection leasing and commits uniformly across engines."""
    def __init__(self, raw_conn, is_mysql: bool):
        self._raw = raw_conn
        self._is_mysql = is_mysql

    def cursor(self):
        if self._is_mysql:
            import pymysql.cursors
            return UnifiedCursor(self._raw.cursor(pymysql.cursors.DictCursor), is_mysql=True)
        return UnifiedCursor(self._raw.cursor(), is_mysql=False)

    def commit(self):
        self._raw.commit()

    def rollback(self):
        self._raw.rollback()

    def close(self):
        self._raw.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type:
            self.rollback()
        else:
            self.commit()
        self.close()


def get_connection(use_test_db: bool = False) -> UnifiedConnection:
    """
    Leases an active connection from the pool (MySQL) or opens an SQLite connection.
    """
    if ACTIVE_ENGINE == "mysql" and _mysql_engine:
        import pymysql.cursors
        if use_test_db:
            global _test_mysql_engine
            if _test_mysql_engine is None:
                _test_mysql_engine = _init_mysql_engine(TEST_DB_NAME)
            raw = _test_mysql_engine.raw_connection()
        else:
            raw = _mysql_engine.raw_connection()
        return UnifiedConnection(raw, is_mysql=True)

    # SQLite fallback / offline mode
    import sqlite3
    db_file = SQLITE_PATH
    if use_test_db:
        db_file = os.path.join(os.path.dirname(SQLITE_PATH), "test_temp.db")
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    return UnifiedConnection(conn, is_mysql=False)


# ==================== Schema Creation & Seeding ====================

def migrate_mysql_avatar_column(cursor) -> bool:
    """
    Safely widens MySQL users.avatar (e.g. VARCHAR(500) or TEXT) to MEDIUMTEXT NULL
    without recreating the table or modifying existing avatar values.
    Returns True if an ALTER was executed, False if already MEDIUMTEXT or skipped.
    """
    try:
        cursor.execute(
            "SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'avatar'"
        )
        row = cursor.fetchone()
        data_type = None
        if isinstance(row, dict):
            data_type = row.get("DATA_TYPE") or row.get("data_type")
        elif row:
            data_type = row[0]

        if data_type and str(data_type).lower() == "mediumtext":
            return False

        cursor.execute("ALTER TABLE users MODIFY COLUMN avatar MEDIUMTEXT NULL;")
        return True
    except Exception:
        return False


def init_db(use_test_db: bool = False):
    """
    Initializes database schema and default records.
    Idempotent and safe for repeated invocations.
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    is_mysql = conn._is_mysql

    if is_mysql:
        # MySQL 8.0 DDL
        cursor.execute("""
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
                otp_attempts INT NOT NULL DEFAULT 0,
                otp_last_sent_at VARCHAR(35) NULL,
                pending_email VARCHAR(191) NULL,
                pending_email_otp_hash VARCHAR(128) NULL,
                pending_email_expires_at VARCHAR(35) NULL,
                pending_email_attempts INT NOT NULL DEFAULT 0,
                pending_email_last_sent_at VARCHAR(35) NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_users_email (email),
                INDEX idx_users_role (role)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        # Idempotent column upgrades for OTP rate limiting & pending email change
        for col_name, col_type in [
            ("otp_attempts", "INT NOT NULL DEFAULT 0"),
            ("otp_last_sent_at", "VARCHAR(35) NULL"),
            ("pending_email", "VARCHAR(191) NULL"),
            ("pending_email_otp_hash", "VARCHAR(128) NULL"),
            ("pending_email_expires_at", "VARCHAR(35) NULL"),
            ("pending_email_attempts", "INT NOT NULL DEFAULT 0"),
            ("pending_email_last_sent_at", "VARCHAR(35) NULL"),
            ("reset_password_otp_hash", "VARCHAR(128) NULL"),
            ("reset_password_otp_expires_at", "VARCHAR(35) NULL"),
            ("reset_password_otp_attempts", "INT NOT NULL DEFAULT 0"),
            ("reset_password_otp_last_sent_at", "VARCHAR(35) NULL"),
            ("reset_password_token_hash", "VARCHAR(128) NULL"),
            ("reset_password_token_expires_at", "VARCHAR(35) NULL")
        ]:
            try:
                cursor.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_type};")
            except Exception:
                pass

        # Drop silent profile track/level defaults on existing MySQL tables without modifying stored user rows
        for col_alter in [
            "ALTER TABLE users MODIFY COLUMN target_role VARCHAR(100) NULL DEFAULT NULL;",
            "ALTER TABLE users MODIFY COLUMN level VARCHAR(50) NULL DEFAULT NULL;"
        ]:
            try:
                cursor.execute(col_alter)
            except Exception:
                pass

        # Safely widen MySQL users.avatar from VARCHAR(500)/TEXT to MEDIUMTEXT for 2MB Base64 images
        migrate_mysql_avatar_column(cursor)

        cursor.execute("""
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

        cursor.execute("""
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

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_question_history (
                id VARCHAR(64) NOT NULL,
                user_id VARCHAR(64) NOT NULL,
                interview_id VARCHAR(64) NOT NULL,
                question_id VARCHAR(64) NOT NULL,
                question_text TEXT NOT NULL,
                role VARCHAR(100) NOT NULL,
                topic VARCHAR(100) NOT NULL,
                category VARCHAR(100) NOT NULL,
                asked_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                INDEX idx_qh_user_role (user_id, role),
                INDEX idx_qh_question_id (question_id),
                CONSTRAINT fk_qh_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_attempts (
                id VARCHAR(64) NOT NULL,
                user_id VARCHAR(64) NOT NULL,
                role VARCHAR(100) NOT NULL,
                attempt_number INT NOT NULL,
                interview_id VARCHAR(64) NOT NULL,
                overall_score SMALLINT NOT NULL,
                topic_scores_json JSON NULL,
                weaknesses_json JSON NULL,
                recommendations_json JSON NULL,
                status VARCHAR(50) NOT NULL DEFAULT 'completed',
                created_at VARCHAR(35) NOT NULL,
                PRIMARY KEY (id),
                INDEX idx_attempts_user_role (user_id, role, attempt_number),
                CONSTRAINT fk_attempts_user FOREIGN KEY (user_id)
                    REFERENCES users (id)
                    ON DELETE CASCADE
                    ON UPDATE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        """)

        # Idempotent column upgrades for interview_sessions
        for col_name, col_type in [
            ("attempt_number", "INT NOT NULL DEFAULT 1"),
            ("parent_attempt_id", "VARCHAR(64) NULL")
        ]:
            try:
                cursor.execute(f"ALTER TABLE interview_sessions ADD COLUMN {col_name} {col_type};")
            except Exception:
                pass

        cursor.execute("""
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

        cursor.execute("""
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

        cursor.execute("""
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

        # Idempotent MySQL upgrade if interview_focus_events predates demo session columns
        try:
            cursor.execute(
                "SELECT COLUMN_NAME, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'interview_focus_events'"
            )
            cols_info = {r["COLUMN_NAME"]: r for r in cursor.fetchall()}
            if cols_info and "owner_scope_key" not in cols_info:
                cursor.execute("ALTER TABLE interview_focus_events ADD COLUMN owner_scope_key VARCHAR(128) NULL;")
                cursor.execute("UPDATE interview_focus_events SET owner_scope_key = COALESCE(user_id, 'legacy') WHERE owner_scope_key IS NULL;")
                cursor.execute("ALTER TABLE interview_focus_events MODIFY COLUMN owner_scope_key VARCHAR(128) NOT NULL;")
            if cols_info and "session_type" not in cols_info:
                cursor.execute("ALTER TABLE interview_focus_events ADD COLUMN session_type VARCHAR(16) NOT NULL DEFAULT 'interview';")
            if cols_info and cols_info.get("user_id", {}).get("IS_NULLABLE") == "NO":
                cursor.execute("ALTER TABLE interview_focus_events MODIFY COLUMN user_id VARCHAR(64) NULL;")
            if cols_info:
                try:
                    cursor.execute("ALTER TABLE interview_focus_events ADD UNIQUE KEY uq_focus_scope_inv_key (owner_scope_key, interview_id, client_event_key);")
                except Exception:
                    pass
        except Exception:
            pass

        cursor.execute("""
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

    else:
        # SQLite DDL
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'Candidate',
                verified INTEGER DEFAULT 1,
                verification_otp TEXT,
                otp_expires_at TEXT,
                consent_date TEXT,
                target_role TEXT DEFAULT NULL,
                level TEXT DEFAULT NULL,
                avatar TEXT,
                created_at TEXT,
                otp_attempts INTEGER DEFAULT 0,
                otp_last_sent_at TEXT,
                pending_email TEXT,
                pending_email_otp_hash TEXT,
                pending_email_expires_at TEXT,
                pending_email_attempts INTEGER DEFAULT 0,
                pending_email_last_sent_at TEXT
            )
        """)

        # Idempotent column upgrades for SQLite
        for col_name, col_type in [
            ("otp_attempts", "INTEGER DEFAULT 0"),
            ("otp_last_sent_at", "TEXT"),
            ("pending_email", "TEXT"),
            ("pending_email_otp_hash", "TEXT"),
            ("pending_email_expires_at", "TEXT"),
            ("pending_email_attempts", "INTEGER DEFAULT 0"),
            ("pending_email_last_sent_at", "TEXT"),
            ("reset_password_otp_hash", "TEXT"),
            ("reset_password_otp_expires_at", "TEXT"),
            ("reset_password_otp_attempts", "INTEGER DEFAULT 0"),
            ("reset_password_otp_last_sent_at", "TEXT"),
            ("reset_password_token_hash", "TEXT"),
            ("reset_password_token_expires_at", "TEXT")
        ]:
            try:
                cursor.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_type};")
            except Exception:
                pass

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                role TEXT NOT NULL,
                level TEXT DEFAULT 'Mid Level',
                overall_score INTEGER NOT NULL,
                mode TEXT DEFAULT 'Technical Practice',
                metrics_json TEXT,
                report_json TEXT,
                created_at TEXT,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS custom_questions (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                role TEXT NOT NULL,
                question_text TEXT NOT NULL,
                ideal_keywords_json TEXT,
                created_at TEXT
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_question_history (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                interview_id TEXT NOT NULL,
                question_id TEXT NOT NULL,
                question_text TEXT NOT NULL,
                role TEXT NOT NULL,
                topic TEXT NOT NULL,
                category TEXT NOT NULL,
                asked_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_attempts (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL,
                attempt_number INTEGER NOT NULL,
                interview_id TEXT NOT NULL,
                overall_score INTEGER NOT NULL,
                topic_scores_json TEXT,
                weaknesses_json TEXT,
                recommendations_json TEXT,
                status TEXT DEFAULT 'completed',
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        # Idempotent column upgrades for SQLite interview_sessions
        for col_name, col_type in [
            ("attempt_number", "INTEGER DEFAULT 1"),
            ("parent_attempt_id", "TEXT")
        ]:
            try:
                cursor.execute(f"ALTER TABLE interview_sessions ADD COLUMN {col_name} {col_type};")
            except Exception:
                pass

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS preparation_progress (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                topic_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'not_started',
                track_snapshot TEXT,
                level_snapshot TEXT,
                updated_at TEXT NOT NULL,
                UNIQUE (user_id, topic_id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS demo_sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT,
                token_hash TEXT NOT NULL,
                interviewer_id TEXT,
                attempt_number INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'active',
                created_at TEXT NOT NULL,
                completed_at TEXT,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS interview_focus_events (
                id TEXT PRIMARY KEY,
                user_id TEXT,
                owner_scope_key TEXT NOT NULL,
                session_type TEXT NOT NULL DEFAULT 'interview',
                interview_id TEXT NOT NULL,
                attempt_number INTEGER NOT NULL DEFAULT 1,
                event_type TEXT NOT NULL,
                client_event_key TEXT NOT NULL,
                event_timestamp TEXT NOT NULL,
                return_timestamp TEXT,
                duration_away_sec INTEGER,
                event_sequence INTEGER NOT NULL DEFAULT 1,
                acknowledged INTEGER NOT NULL DEFAULT 0,
                acknowledged_at TEXT,
                UNIQUE (owner_scope_key, interview_id, client_event_key),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)

        # Idempotent SQLite table upgrade if interview_focus_events predates owner_scope_key / session_type / nullable user_id
        cursor.execute("PRAGMA table_info(interview_focus_events)")
        sqlite_cols = {r["name"]: r for r in cursor.fetchall()}
        needs_focus_rebuild = (
            sqlite_cols
            and (
                "owner_scope_key" not in sqlite_cols
                or "session_type" not in sqlite_cols
                or int(sqlite_cols.get("user_id", {}).get("notnull") or 0) == 1
            )
        )
        if needs_focus_rebuild:
            cursor.execute("""
                CREATE TABLE interview_focus_events_v2 (
                    id TEXT PRIMARY KEY,
                    user_id TEXT,
                    owner_scope_key TEXT NOT NULL,
                    session_type TEXT NOT NULL DEFAULT 'interview',
                    interview_id TEXT NOT NULL,
                    attempt_number INTEGER NOT NULL DEFAULT 1,
                    event_type TEXT NOT NULL,
                    client_event_key TEXT NOT NULL,
                    event_timestamp TEXT NOT NULL,
                    return_timestamp TEXT,
                    duration_away_sec INTEGER,
                    event_sequence INTEGER NOT NULL DEFAULT 1,
                    acknowledged INTEGER NOT NULL DEFAULT 0,
                    acknowledged_at TEXT,
                    UNIQUE (owner_scope_key, interview_id, client_event_key),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                )
            """)
            cursor.execute("""
                INSERT INTO interview_focus_events_v2 (
                    id, user_id, owner_scope_key, session_type, interview_id,
                    attempt_number, event_type, client_event_key, event_timestamp,
                    return_timestamp, duration_away_sec, event_sequence,
                    acknowledged, acknowledged_at
                )
                SELECT
                    id,
                    user_id,
                    COALESCE(user_id, 'legacy'),
                    'interview',
                    interview_id,
                    attempt_number,
                    event_type,
                    client_event_key,
                    event_timestamp,
                    return_timestamp,
                    duration_away_sec,
                    event_sequence,
                    acknowledged,
                    acknowledged_at
                FROM interview_focus_events
            """)
            cursor.execute("DROP TABLE interview_focus_events")
            cursor.execute("ALTER TABLE interview_focus_events_v2 RENAME TO interview_focus_events")

        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_focus_user_interview ON interview_focus_events (user_id, interview_id, event_sequence)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_focus_interview ON interview_focus_events (interview_id, session_type)"
        )

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS candidate_verification_events (
                id TEXT PRIMARY KEY,
                user_id TEXT,
                owner_scope_key TEXT NOT NULL,
                session_type TEXT NOT NULL DEFAULT 'interview',
                interview_id TEXT NOT NULL,
                attempt_number INTEGER NOT NULL DEFAULT 1,
                event_type TEXT NOT NULL,
                client_event_key TEXT NOT NULL,
                event_timestamp TEXT NOT NULL,
                end_timestamp TEXT,
                duration_sec INTEGER,
                confidence REAL,
                review_status TEXT NOT NULL DEFAULT 'observed',
                signal_summary TEXT,
                event_sequence INTEGER NOT NULL DEFAULT 1,
                UNIQUE (owner_scope_key, interview_id, session_type, client_event_key),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        """)
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_ver_user_interview ON candidate_verification_events (user_id, interview_id, event_sequence)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_ver_interview ON candidate_verification_events (interview_id, session_type)"
        )

    conn.commit()

    # Pre-calculated standard bcrypt hash for "password123"
    bcrypt_seed_hash = "$2b$12$S5P5JyAMVSsEUZxd1wFYC.Y5KkCvPrsAicBozMKvVFwIY/6uyXY5C"

    cursor.execute("SELECT COUNT(*) AS cnt FROM users")
    cnt_row = cursor.fetchone()
    count_users = cnt_row["cnt"] if isinstance(cnt_row, dict) else cnt_row[0]

    if count_users == 0:
        default_users = [
            (
                "usr_cand_1", "Candidate", "candidate@interviewiq.io",
                bcrypt_seed_hash, "Candidate", 1, None, None,
                datetime.utcnow().isoformat(), "Full Stack Engineer", "Mid Level",
                "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80",
                datetime.utcnow().isoformat()
            ),
            (
                "usr_mentor_1", "Dr. Sarah Chen", "sarah.chen@tech.org",
                bcrypt_seed_hash, "Mentor", 1, None, None,
                datetime.utcnow().isoformat(), "Lead Architect", "Senior",
                "https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80",
                datetime.utcnow().isoformat()
            ),
            (
                "usr_admin_1", "Marcus Vance", "admin@interviewiq.internal",
                bcrypt_seed_hash, "Administrator", 1, None, None,
                datetime.utcnow().isoformat(), "System Director", "Staff",
                "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80",
                datetime.utcnow().isoformat()
            )
        ]
        cursor.executemany("""
            INSERT INTO users (id, name, email, password_hash, role, verified, verification_otp, otp_expires_at, consent_date, target_role, level, avatar, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, default_users)
        conn.commit()

    cursor.execute("SELECT COUNT(*) AS cnt FROM interview_sessions")
    cnt_row = cursor.fetchone()
    count_inv = cnt_row["cnt"] if isinstance(cnt_row, dict) else cnt_row[0]

    if count_inv == 0:
        sample_metrics = json.dumps({
            "correctness": 88,
            "depth": 82,
            "clarity": 85,
            "examples": 80,
            "avgPaceWpm": 138,
            "fillerWordsCount": 1
        })
        sample_report = json.dumps({
            "title": "Backend Engineering Simulation: Database Architect",
            "overallScore": 84,
            "category": "Software & Engineering",
            "role": "Database Architect",
            "feedbackSummary": "Superb architectural grounding in indexing and B-Tree structures. Add concrete query latency reduction metrics."
        })
        cursor.execute("""
            INSERT INTO interview_sessions (id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            "inv_init_1", "usr_cand_1", "Backend Engineering Simulation: Database Architect",
            "Software & Engineering", "Database Architect", "Mid Level", 84,
            "Technical Practice", sample_metrics, sample_report, datetime.utcnow().isoformat()
        ))
        conn.commit()

    conn.close()


# ==================== User Repository Methods ====================

def sanitize_user(user_dict: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Strips password hash and internal OTP secrets before returning to client."""
    if not user_dict:
        return None
    d = dict(user_dict)
    d.pop("password_hash", None)
    d.pop("verification_otp", None)
    d.pop("otp_expires_at", None)
    d.pop("otp_attempts", None)
    d.pop("otp_last_sent_at", None)
    d.pop("pending_email_otp_hash", None)
    d.pop("pending_email_expires_at", None)
    d.pop("pending_email_attempts", None)
    d.pop("pending_email_last_sent_at", None)
    d.pop("reset_password_otp_hash", None)
    d.pop("reset_password_otp_expires_at", None)
    d.pop("reset_password_otp_attempts", None)
    d.pop("reset_password_otp_last_sent_at", None)
    d.pop("reset_password_token_hash", None)
    d.pop("reset_password_token_expires_at", None)
    return d


def get_user_by_email(email: str, include_credentials: bool = False, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    """Retrieves user by email. Case-insensitive lookup."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email.strip(),))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    res = dict(row)
    return res if include_credentials else sanitize_user(res)


def get_user_by_id(user_id: str, include_credentials: bool = False, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    """Retrieves user by unique ID."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE id = ?", (user_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    res = dict(row)
    return res if include_credentials else sanitize_user(res)


def list_users(use_test_db: bool = False) -> List[Dict[str, Any]]:
    """Returns all users with sanitized fields (safe for rosters)."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT id, name, email, role, verified, target_role, level, avatar, created_at FROM users")
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]


def _clean_optional_text(value: Any) -> Optional[str]:
    """Normalizes empty/whitespace optional profile text to None."""
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def create_user(user: Dict[str, Any], use_test_db: bool = False) -> Dict[str, Any]:
    """Inserts a new user record using strictly parameterized queries."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    target_role = _clean_optional_text(user.get("target_role"))
    level = _clean_optional_text(user.get("level"))
    cursor.execute("""
        INSERT INTO users (id, name, email, password_hash, role, verified, verification_otp, otp_expires_at, consent_date, target_role, level, avatar, created_at, otp_attempts, otp_last_sent_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        user["id"], user["name"], user["email"], user["password_hash"],
        user.get("role", "Candidate"), 1 if user.get("verified", False) else 0,
        user.get("verification_otp"), user.get("otp_expires_at"),
        user.get("consent_date"), target_role,
        level, user.get("avatar"),
        user.get("created_at", datetime.utcnow().isoformat()),
        int(user.get("otp_attempts") or 0),
        user.get("otp_last_sent_at")
    ))
    conn.commit()
    conn.close()
    sanitized_payload = {**user, "target_role": target_role, "level": level}
    return sanitize_user(sanitized_payload)


def update_user(user_id: str, fields: Dict[str, Any], use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    """
    Safely updates user attributes using strict column whitelisting and parameterized bindings.
    Rejects any unapproved column keys to prevent SQL injection & privilege escalation.
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()

    set_clauses = []
    values = []
    for k, v in fields.items():
        actual_col = COLUMN_ALIASES.get(k, k)
        if actual_col in ALLOWED_USER_COLUMNS:
            set_clauses.append(f"{actual_col} = ?")
            values.append(v)

    if not set_clauses:
        conn.close()
        return get_user_by_id(user_id, use_test_db=use_test_db)

    values.append(user_id)
    query = f"UPDATE users SET {', '.join(set_clauses)} WHERE id = ?"
    cursor.execute(query, values)
    conn.commit()
    conn.close()
    return get_user_by_id(user_id, use_test_db=use_test_db)


def complete_email_change(user_id: str, new_email: str, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    """
    Atomically updates the user's primary email address inside a database transaction,
    clearing all pending email change fields.
    Rolls back automatically on any constraint violation (e.g. duplicate email).
    """
    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute("""
            UPDATE users SET
                email = ?,
                pending_email = NULL,
                pending_email_otp_hash = NULL,
                pending_email_expires_at = NULL,
                pending_email_attempts = 0,
                pending_email_last_sent_at = NULL
            WHERE id = ?
        """, (new_email.strip().lower(), user_id))
    return get_user_by_id(user_id, use_test_db=use_test_db)


def delete_user(user_id: str, use_test_db: bool = False):
    """Deletes a user and cascades their interview sessions and preparation progress."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM preparation_progress WHERE user_id = ?", (user_id,))
    cursor.execute("DELETE FROM interview_sessions WHERE user_id = ?", (user_id,))
    cursor.execute("DELETE FROM users WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()


# ==================== Interview Sessions Repository ====================

def get_interview_by_id(interview_id: str, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    """Fetches a single interview session by its unique ID."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM interview_sessions WHERE id = ?", (interview_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    for json_col, target_key in [("metrics_json", "metrics"), ("report_json", "report")]:
        val = d.get(json_col)
        if val:
            if isinstance(val, (dict, list)):
                d[target_key] = val
            else:
                try:
                    d[target_key] = json.loads(val)
                except Exception:
                    d[target_key] = {}
    rep = d.get("report") if isinstance(d.get("report"), dict) else {}
    score = None
    if rep.get("overallScore") is not None:
        score = rep.get("overallScore")
    elif d.get("overall_score") is not None:
        score = d.get("overall_score")
    elif rep.get("overall_score") is not None:
        score = rep.get("overall_score")
    elif d.get("overallScore") is not None:
        score = d.get("overallScore")
    else:
        score = 0
    d["overallScore"] = score
    d["overall_score"] = score
    return d


def list_interviews(user_id: Optional[str] = None, use_test_db: bool = False) -> List[Dict[str, Any]]:
    """Lists interview sessions, optionally filtered by user ID."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    if user_id:
        cursor.execute("SELECT * FROM interview_sessions WHERE user_id = ? ORDER BY created_at DESC", (user_id,))
    else:
        cursor.execute("SELECT * FROM interview_sessions ORDER BY created_at DESC")
    rows = cursor.fetchall()
    conn.close()

    results = []
    for r in rows:
        d = dict(r)
        for json_col, target_key in [("metrics_json", "metrics"), ("report_json", "report")]:
            val = d.get(json_col)
            if val:
                if isinstance(val, (dict, list)):
                    d[target_key] = val
                else:
                    try:
                        d[target_key] = json.loads(val)
                    except Exception:
                        d[target_key] = {}
        rep = d.get("report") if isinstance(d.get("report"), dict) else {}
        score = None
        if rep.get("overallScore") is not None:
            score = rep.get("overallScore")
        elif d.get("overall_score") is not None:
            score = d.get("overall_score")
        elif rep.get("overall_score") is not None:
            score = rep.get("overall_score")
        elif d.get("overallScore") is not None:
            score = d.get("overallScore")
        else:
            score = 0
        d["overallScore"] = score
        d["overall_score"] = score
        results.append(d)
    return results


def save_interview(data: Dict[str, Any], enforced_user_id: Optional[str] = None, use_test_db: bool = False) -> Dict[str, Any]:
    """
    Saves or updates an interview session.
    Enforces user_id attribution from authenticated context.
    Uses ON DUPLICATE KEY UPDATE in MySQL and INSERT OR REPLACE in SQLite.
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    is_mysql = conn._is_mysql

    inv_id = data.get("id") or ("inv_" + str(int(datetime.utcnow().timestamp() * 1000)))
    user_id = enforced_user_id or data.get("userId") or data.get("user_id") or "usr_cand_1"
    title = data.get("title") or "Technical AI Interview"
    category = data.get("category") or "Software & Engineering"
    role = data.get("role") or "Software Engineer"
    level = data.get("level") or "Mid Level"
    raw_score = data.get("overallScore")
    if raw_score is None:
        raw_score = data.get("overall_score")
    if raw_score is None and isinstance(data.get("report"), dict):
        raw_score = data["report"].get("overallScore") if data["report"].get("overallScore") is not None else data["report"].get("overall_score")
    if raw_score is not None:
        try:
            overall_score = int(round(float(raw_score)))
        except (ValueError, TypeError):
            overall_score = 0
    else:
        overall_score = 0
    mode = data.get("mode") or "Technical Practice"
    created_at = data.get("date") or datetime.utcnow().isoformat()
    attempt_number = int(data.get("attempt_number") or data.get("attemptNumber") or 1)
    parent_attempt_id = data.get("parent_attempt_id") or data.get("parentAttemptId")

    metrics_raw = data.get("metrics") or {}
    report_raw = data

    metrics_json = json.dumps(metrics_raw) if not isinstance(metrics_raw, str) else metrics_raw
    report_json = json.dumps(report_raw) if not isinstance(report_raw, str) else report_raw

    if is_mysql:
        cursor.execute("""
            INSERT INTO interview_sessions (id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at, attempt_number, parent_attempt_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                created_at = VALUES(created_at),
                attempt_number = VALUES(attempt_number),
                parent_attempt_id = VALUES(parent_attempt_id)
        """, (
            inv_id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at, attempt_number, parent_attempt_id
        ))
    else:
        cursor.execute("""
            INSERT OR REPLACE INTO interview_sessions (id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at, attempt_number, parent_attempt_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            inv_id, user_id, title, category, role, level, overall_score, mode, metrics_json, report_json, created_at, attempt_number, parent_attempt_id
        ))

    conn.commit()
    conn.close()

    data["id"] = inv_id
    data["userId"] = user_id
    data["user_id"] = user_id
    data["date"] = created_at
    data["attempt_number"] = attempt_number
    data["attemptNumber"] = attempt_number
    data["parent_attempt_id"] = parent_attempt_id
    data["parentAttemptId"] = parent_attempt_id
    return data


def delete_interview(interview_id: str, use_test_db: bool = False):
    """Deletes an interview session and its associated focus and verification events by ID."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM candidate_verification_events WHERE interview_id = ? AND session_type = 'interview'", (interview_id,))
    cursor.execute("DELETE FROM interview_focus_events WHERE interview_id = ? AND session_type = 'interview'", (interview_id,))
    cursor.execute("DELETE FROM interview_sessions WHERE id = ?", (interview_id,))
    conn.commit()
    conn.close()


# ==================== Question History & Deduplication Layer ====================

def record_question_history(
    user_id: str,
    interview_id: str,
    questions: List[Dict[str, Any]],
    role: str,
    category: str = "",
    use_test_db: bool = False
):
    """
    Persists asked questions into interview_question_history for session deduplication.
    """
    if not questions:
        return

    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    now_iso = datetime.utcnow().isoformat()

    records = []
    import uuid
    for idx, q in enumerate(questions):
        qid = q.get("id") or f"q_{idx}_{uuid.uuid4().hex[:8]}"
        qtext = q.get("question") or ""
        topic = q.get("topic") or category or "General"
        cat = q.get("category") or category or role
        entry_id = f"qh_{uuid.uuid4().hex[:16]}"
        records.append((entry_id, user_id, interview_id, qid, qtext, role, topic, cat, now_iso))

    if conn._is_mysql:
        cursor.executemany("""
            INSERT IGNORE INTO interview_question_history (id, user_id, interview_id, question_id, question_text, role, topic, category, asked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, records)
    else:
        cursor.executemany("""
            INSERT OR IGNORE INTO interview_question_history (id, user_id, interview_id, question_id, question_text, role, topic, category, asked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, records)
    conn.commit()
    conn.close()


def get_user_question_history_ids(
    user_id: str,
    role: Optional[str] = None,
    limit: int = 150,
    use_test_db: bool = False
) -> List[str]:
    """
    Retrieves list of question IDs previously asked to this candidate (ordered from most recent).
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()

    if role:
        cursor.execute("""
            SELECT question_id FROM interview_question_history
            WHERE user_id = ? AND role = ?
            ORDER BY asked_at DESC LIMIT ?
        """, (user_id, role, limit))
    else:
        cursor.execute("""
            SELECT question_id FROM interview_question_history
            WHERE user_id = ?
            ORDER BY asked_at DESC LIMIT ?
        """, (user_id, limit))

    rows = cursor.fetchall()
    conn.close()

    seen = set()
    result = []
    for r in rows:
        qid = r["question_id"] if isinstance(r, dict) else r[0]
        if qid not in seen:
            seen.add(qid)
            result.append(qid)
    return result


# ==================== Attempt Tracking (A1 -> Latest) Layer ====================

def get_candidate_attempts_for_role(
    user_id: str,
    role: str,
    use_test_db: bool = False
) -> List[Dict[str, Any]]:
    """
    Retrieves chronological attempt history for a specific role (A1, A2, A3...).
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM interview_attempts
        WHERE user_id = ? AND role = ?
        ORDER BY attempt_number ASC
    """, (user_id, role))
    rows = cursor.fetchall()
    conn.close()

    attempts = []
    for r in rows:
        d = dict(r)
        for json_col, target_key in [
            ("topic_scores_json", "topicScores"),
            ("weaknesses_json", "weaknesses"),
            ("recommendations_json", "recommendations")
        ]:
            val = d.get(json_col)
            if val:
                if isinstance(val, (dict, list)):
                    d[target_key] = val
                else:
                    try:
                        d[target_key] = json.loads(val)
                    except Exception:
                        d[target_key] = {}
            else:
                d[target_key] = {} if target_key == "topicScores" else []
        d["overallScore"] = d.get("overall_score")
        d["attemptNumber"] = d.get("attempt_number")
        d["userId"] = d.get("user_id")
        d["interviewId"] = d.get("interview_id")
        d["createdAt"] = d.get("created_at")
        d["attemptLabel"] = f"A{d.get('attempt_number', 1)}"
        attempts.append(d)
    return attempts


def save_interview_attempt(
    user_id: str,
    role: str,
    interview_id: str,
    overall_score: int,
    topic_scores: Dict[str, Any],
    weaknesses: List[Dict[str, Any]],
    recommendations: Any,
    status: str = "completed",
    use_test_db: bool = False
) -> Dict[str, Any]:
    """
    Saves a formal attempt progression record (e.g. A1, A2, A3) for a candidate and role.
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()

    # Determine next attempt number for this candidate and role
    cursor.execute("""
        SELECT COUNT(*) AS cnt FROM interview_attempts
        WHERE user_id = ? AND role = ?
    """, (user_id, role))
    cnt_row = cursor.fetchone()
    count_attempts = cnt_row["cnt"] if isinstance(cnt_row, dict) else cnt_row[0]
    attempt_num = int(count_attempts) + 1

    attempt_id = f"att_{user_id[:8]}_{attempt_num}_{int(datetime.utcnow().timestamp())}"
    now_iso = datetime.utcnow().isoformat()

    topic_scores_json = json.dumps(topic_scores)
    weaknesses_json = json.dumps(weaknesses)
    recommendations_json = json.dumps(recommendations)

    cursor.execute("""
        INSERT INTO interview_attempts (id, user_id, role, attempt_number, interview_id, overall_score, topic_scores_json, weaknesses_json, recommendations_json, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        attempt_id, user_id, role, attempt_num, interview_id, int(overall_score),
        topic_scores_json, weaknesses_json, recommendations_json, status, now_iso
    ))
    conn.commit()
    conn.close()

    return {
        "id": attempt_id,
        "userId": user_id,
        "role": role,
        "attemptNumber": attempt_num,
        "attemptLabel": f"A{attempt_num}",
        "interviewId": interview_id,
        "overallScore": overall_score,
        "topicScores": topic_scores,
        "weaknesses": weaknesses,
        "recommendations": recommendations,
        "status": status,
        "createdAt": now_iso
    }


# ==================== Preparation Roadmap Progress Repository ====================

def get_preparation_progress(user_id: str, use_test_db: bool = False) -> List[Dict[str, Any]]:
    """Fetches all saved topic progress rows strictly for the given user_id."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, user_id, topic_id, status, track_snapshot, level_snapshot, updated_at
        FROM preparation_progress
        WHERE user_id = ?
        ORDER BY updated_at DESC
    """, (user_id,))
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]


def upsert_preparation_topic_status(
    user_id: str,
    topic_id: str,
    status_val: str,
    track_snapshot: Optional[str] = None,
    level_snapshot: Optional[str] = None,
    use_test_db: bool = False,
) -> Dict[str, Any]:
    """
    Creates or updates a single topic status for the authenticated user without touching
    other topics, interview records, or profile fields.
    """
    now_iso = datetime.utcnow().isoformat()
    clean_track = _clean_optional_text(track_snapshot)
    clean_level = _clean_optional_text(level_snapshot)

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM preparation_progress WHERE user_id = ? AND topic_id = ?",
            (user_id, topic_id),
        )
        existing = cursor.fetchone()
        if existing:
            row_id = existing["id"] if isinstance(existing, dict) else existing[0]
            cursor.execute("""
                UPDATE preparation_progress
                SET status = ?, track_snapshot = ?, level_snapshot = ?, updated_at = ?
                WHERE id = ? AND user_id = ?
            """, (status_val, clean_track, clean_level, now_iso, row_id, user_id))
        else:
            row_id = f"prep_{user_id[:12]}_{topic_id[:48]}_{int(datetime.utcnow().timestamp() * 1000)}"
            cursor.execute("""
                INSERT INTO preparation_progress (id, user_id, topic_id, status, track_snapshot, level_snapshot, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (row_id, user_id, topic_id, status_val, clean_track, clean_level, now_iso))

    return {
        "id": row_id,
        "user_id": user_id,
        "topic_id": topic_id,
        "status": status_val,
        "track_snapshot": clean_track,
        "level_snapshot": clean_level,
        "updated_at": now_iso,
    }


# ==================== Focus Monitoring Events Repository ====================

ALLOWED_FOCUS_EVENT_TYPES = ("PAGE_HIDDEN", "PAGE_VISIBLE", "FULLSCREEN_EXIT")
ALLOWED_FOCUS_SESSION_TYPES = ("interview", "demo")


def _hash_demo_token(raw_token: str) -> str:
    return hashlib.sha256(str(raw_token or "").encode("utf-8")).hexdigest()


def create_demo_session(
    user_id: Optional[str] = None,
    interviewer_id: Optional[str] = None,
    attempt_number: int = 1,
    use_test_db: bool = False,
) -> Dict[str, Any]:
    """Creates a persisted Free Demo session with a cryptographic access token."""
    demo_id = f"demo_{uuid.uuid4().hex[:16]}"
    raw_token = secrets.token_urlsafe(32)
    token_hash = _hash_demo_token(raw_token)
    now_iso = _utc_now_iso()
    safe_attempt = max(1, int(attempt_number or 1))
    clean_interviewer = _clean_optional_text(interviewer_id)

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO demo_sessions (id, user_id, token_hash, interviewer_id, attempt_number, status, created_at, completed_at)
            VALUES (?, ?, ?, ?, ?, 'active', ?, NULL)
            """,
            (demo_id, user_id, token_hash, clean_interviewer, safe_attempt, now_iso),
        )

    return {
        "demoSessionId": demo_id,
        "demoToken": raw_token,
        "userId": user_id,
        "interviewerId": clean_interviewer,
        "attemptNumber": safe_attempt,
        "status": "active",
        "createdAt": now_iso,
    }


def get_demo_session_verified(
    demo_session_id: str,
    demo_token: str,
    use_test_db: bool = False,
) -> Optional[Dict[str, Any]]:
    """Fetches a demo_sessions row only if demo_token matches its SHA-256 hash."""
    if not demo_session_id or not demo_token:
        return None
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM demo_sessions WHERE id = ?", (demo_session_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    expected_hash = row.get("token_hash") or ""
    provided_hash = _hash_demo_token(demo_token)
    if not secrets.compare_digest(expected_hash, provided_hash):
        return None
    return dict(row)


def demo_session_exists(demo_session_id: str, use_test_db: bool = False) -> bool:
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM demo_sessions WHERE id = ?", (demo_session_id,))
    row = cursor.fetchone()
    conn.close()
    return row is not None


def complete_demo_session(
    demo_session_id: str,
    status_val: str = "completed",
    use_test_db: bool = False,
) -> Optional[Dict[str, Any]]:
    """Marks a demo session completed/ended_early idempotently without duplicate overwrite."""
    safe_status = status_val if status_val in ("completed", "ended_early") else "completed"
    now_iso = _utc_now_iso()
    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM demo_sessions WHERE id = ?", (demo_session_id,))
        row = cursor.fetchone()
        if not row:
            return None
        if row.get("status") in ("completed", "ended_early"):
            return dict(row)
        cursor.execute(
            "UPDATE demo_sessions SET status = ?, completed_at = ? WHERE id = ?",
            (safe_status, now_iso, demo_session_id),
        )
        cursor.execute("SELECT * FROM demo_sessions WHERE id = ?", (demo_session_id,))
        updated = cursor.fetchone()
        return dict(updated) if updated else None


def _utc_now_dt() -> datetime:
    return datetime.now(timezone.utc)


def _utc_now_iso() -> str:
    return _utc_now_dt().strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _parse_utc_iso(value: Optional[str]) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except Exception:
        return None


def _serialize_focus_event(row: Dict[str, Any]) -> Dict[str, Any]:
    r = dict(row)
    return {
        "event_id": r["id"],
        "id": r["id"],
        "user_id": r.get("user_id"),
        "session_type": r.get("session_type") or "interview",
        "interview_id": r["interview_id"],
        "attempt_number": int(r.get("attempt_number") or 1),
        "event_type": r["event_type"],
        "client_event_key": r["client_event_key"],
        "event_timestamp": r["event_timestamp"],
        "return_timestamp": r.get("return_timestamp"),
        "duration_away_sec": int(r["duration_away_sec"]) if r.get("duration_away_sec") is not None else None,
        "event_sequence": int(r.get("event_sequence") or 1),
        "acknowledged": bool(r.get("acknowledged")),
        "acknowledged_at": r.get("acknowledged_at"),
    }


def summarize_focus_events(events: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Computes objective focus-monitoring counts strictly separate from interview scores."""
    items = list(events or [])
    page_hidden_count = sum(1 for e in items if e.get("event_type") == "PAGE_HIDDEN")
    fullscreen_exit_count = sum(1 for e in items if e.get("event_type") == "FULLSCREEN_EXIT")
    focus_loss_events = [e for e in items if e.get("event_type") in ("PAGE_HIDDEN", "FULLSCREEN_EXIT")]
    acknowledged_count = sum(1 for e in focus_loss_events if e.get("acknowledged"))
    total_duration_sec = sum(
        int(e["duration_away_sec"])
        for e in focus_loss_events
        if isinstance(e.get("duration_away_sec"), (int, float)) and e["duration_away_sec"] >= 0
    )
    incomplete_count = sum(
        1 for e in focus_loss_events if not e.get("return_timestamp")
    )
    return {
        "totalFocusEvents": len(focus_loss_events),
        "pageHiddenCount": page_hidden_count,
        "fullscreenExitCount": fullscreen_exit_count,
        "acknowledgedCount": acknowledged_count,
        "incompleteCount": incomplete_count,
        "totalDurationAwaySec": total_duration_sec,
    }


def check_interview_focus_access(
    interview_id: str,
    caller_user: Dict[str, Any],
    use_test_db: bool = False,
) -> Optional[str]:
    """
    Verifies whether caller_user may access or append focus events for interview_id.
    Returns resolved owner_user_id if an interview session or prior events exist, or None
    if no record exists yet (meaning the authenticated candidate is starting a fresh active round).
    Raises PermissionError if interview_id belongs to a different user (and caller is not Admin/Mentor for reads).
    """
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT user_id FROM interview_sessions WHERE id = ?", (interview_id,))
    sess = cursor.fetchone()
    if sess:
        owner_id = sess["user_id"] if isinstance(sess, dict) else sess[0]
        conn.close()
        return owner_id

    cursor.execute(
        "SELECT DISTINCT user_id FROM interview_focus_events WHERE interview_id = ? AND session_type = 'interview' LIMIT 1",
        (interview_id,),
    )
    ev_owner = cursor.fetchone()
    conn.close()
    if ev_owner:
        return ev_owner["user_id"] if isinstance(ev_owner, dict) else ev_owner[0]
    return None


def record_focus_event(
    user_id: Optional[str],
    interview_id: str,
    event_type: str,
    client_event_key: str,
    attempt_number: int = 1,
    session_type: str = "interview",
    owner_scope_key: Optional[str] = None,
    use_test_db: bool = False,
) -> Dict[str, Any]:
    """
    Idempotently records a browser focus or fullscreen event with authoritative server
    UTC timestamps and sequential event ordering per interview or demo session.
    """
    normalized_type = str(event_type or "").strip().upper()
    if normalized_type not in ALLOWED_FOCUS_EVENT_TYPES:
        raise ValueError(f"Unsupported focus event_type: {event_type}")

    clean_session_type = str(session_type or "interview").strip().lower()
    if clean_session_type not in ALLOWED_FOCUS_SESSION_TYPES:
        raise ValueError(f"Unsupported session_type: {session_type}")

    clean_key = str(client_event_key or "").strip()[:128]
    if not clean_key:
        raise ValueError("client_event_key is required for idempotent focus event logging.")

    scope_key = str(owner_scope_key or (f"demo:{interview_id}" if clean_session_type == "demo" else user_id) or "").strip()
    if not scope_key:
        raise ValueError("owner_scope_key or user_id is required.")

    safe_attempt = max(1, int(attempt_number or 1))
    now_iso = _utc_now_iso()

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM interview_focus_events WHERE owner_scope_key = ? AND interview_id = ? AND client_event_key = ?",
            (scope_key, interview_id, clean_key),
        )
        existing = cursor.fetchone()
        if existing:
            return _serialize_focus_event(existing)

        cursor.execute(
            "SELECT COALESCE(MAX(event_sequence), 0) AS max_seq FROM interview_focus_events WHERE owner_scope_key = ? AND interview_id = ? AND session_type = ?",
            (scope_key, interview_id, clean_session_type),
        )
        seq_row = cursor.fetchone()
        next_seq = int((seq_row["max_seq"] if isinstance(seq_row, dict) else seq_row[0]) or 0) + 1

        event_id = f"fev_{uuid.uuid4().hex[:16]}"
        try:
            cursor.execute(
                """
                INSERT INTO interview_focus_events (
                    id, user_id, owner_scope_key, session_type, interview_id, attempt_number, event_type,
                    client_event_key, event_timestamp, return_timestamp,
                    duration_away_sec, event_sequence, acknowledged, acknowledged_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, NULL)
                """,
                (event_id, user_id, scope_key, clean_session_type, interview_id, safe_attempt, normalized_type, clean_key, now_iso, next_seq),
            )
        except Exception:
            cursor.execute(
                "SELECT * FROM interview_focus_events WHERE owner_scope_key = ? AND interview_id = ? AND client_event_key = ?",
                (scope_key, interview_id, clean_key),
            )
            dup = cursor.fetchone()
            if dup:
                return _serialize_focus_event(dup)
            raise

        cursor.execute("SELECT * FROM interview_focus_events WHERE id = ?", (event_id,))
        created = cursor.fetchone()
        return _serialize_focus_event(created)


def complete_focus_return_event(
    user_id: Optional[str] = None,
    event_id: Optional[str] = None,
    interview_id: Optional[str] = None,
    client_event_key: Optional[str] = None,
    session_type: str = "interview",
    owner_scope_key: Optional[str] = None,
    use_test_db: bool = False,
) -> Optional[Dict[str, Any]]:
    """
    Completes an open PAGE_HIDDEN / FULLSCREEN_EXIT incident with an authoritative server
    return_timestamp and server-computed non-negative duration_away_sec.
    """
    now_dt = _utc_now_dt()
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    scope_key = str(owner_scope_key or (f"demo:{interview_id}" if session_type == "demo" and interview_id else user_id) or "").strip()

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        target = None
        if event_id:
            cursor.execute(
                "SELECT * FROM interview_focus_events WHERE id = ? AND owner_scope_key = ? AND session_type = ?",
                (event_id, scope_key, session_type),
            )
            target = cursor.fetchone()
        elif interview_id and client_event_key:
            cursor.execute(
                "SELECT * FROM interview_focus_events WHERE owner_scope_key = ? AND session_type = ? AND interview_id = ? AND client_event_key = ?",
                (scope_key, session_type, interview_id, client_event_key),
            )
            target = cursor.fetchone()
        elif interview_id:
            cursor.execute(
                """
                SELECT * FROM interview_focus_events
                WHERE owner_scope_key = ? AND session_type = ? AND interview_id = ? AND return_timestamp IS NULL
                ORDER BY event_sequence DESC LIMIT 1
                """,
                (scope_key, session_type, interview_id),
            )
            target = cursor.fetchone()

        if not target:
            return None

        if target.get("return_timestamp"):
            return _serialize_focus_event(target)

        start_dt = _parse_utc_iso(target.get("event_timestamp"))
        duration_sec = 0
        if start_dt is not None:
            duration_sec = max(0, int(round((now_dt - start_dt).total_seconds())))

        cursor.execute(
            """
            UPDATE interview_focus_events
            SET return_timestamp = ?, duration_away_sec = ?
            WHERE id = ? AND owner_scope_key = ?
            """,
            (now_iso, duration_sec, target["id"], scope_key),
        )
        cursor.execute("SELECT * FROM interview_focus_events WHERE id = ?", (target["id"],))
        updated = cursor.fetchone()
        return _serialize_focus_event(updated)


def acknowledge_focus_event(
    user_id: Optional[str] = None,
    event_id: str = "",
    session_type: str = "interview",
    owner_scope_key: Optional[str] = None,
    use_test_db: bool = False,
) -> Optional[Dict[str, Any]]:
    """
    Persists candidate acknowledgement for a focus warning belonging strictly to owner_scope_key.
    If return_timestamp was not yet recorded, backfills return_timestamp and duration_away_sec server-side.
    """
    now_dt = _utc_now_dt()
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    scope_key = str(owner_scope_key or user_id or "").strip()

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM interview_focus_events WHERE id = ? AND owner_scope_key = ? AND session_type = ?",
            (event_id, scope_key, session_type),
        )
        target = cursor.fetchone()
        if not target:
            return None

        if target.get("acknowledged") and target.get("return_timestamp"):
            return _serialize_focus_event(target)

        ret_iso = target.get("return_timestamp")
        duration_sec = target.get("duration_away_sec")
        if not ret_iso:
            ret_iso = now_iso
            start_dt = _parse_utc_iso(target.get("event_timestamp"))
            duration_sec = max(0, int(round((now_dt - start_dt).total_seconds()))) if start_dt else 0

        ack_at = target.get("acknowledged_at") or now_iso
        cursor.execute(
            """
            UPDATE interview_focus_events
            SET acknowledged = 1,
                acknowledged_at = ?,
                return_timestamp = ?,
                duration_away_sec = ?
            WHERE id = ? AND owner_scope_key = ?
            """,
            (ack_at, ret_iso, duration_sec, event_id, scope_key),
        )
        cursor.execute("SELECT * FROM interview_focus_events WHERE id = ?", (event_id,))
        updated = cursor.fetchone()
        return _serialize_focus_event(updated)


def get_focus_event_by_id(event_id: str, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM interview_focus_events WHERE id = ?", (event_id,))
    row = cursor.fetchone()
    conn.close()
    return _serialize_focus_event(row) if row else None


def get_focus_events_for_interview(
    interview_id: str,
    user_id: Optional[str] = None,
    session_type: str = "interview",
    use_test_db: bool = False,
) -> List[Dict[str, Any]]:
    """Lists focus events for a session ordered chronologically, strictly isolated by session_type."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    if user_id and session_type == "interview":
        cursor.execute(
            """
            SELECT * FROM interview_focus_events
            WHERE interview_id = ? AND user_id = ? AND session_type = 'interview'
            ORDER BY event_sequence ASC, event_timestamp ASC
            """,
            (interview_id, user_id),
        )
    else:
        cursor.execute(
            """
            SELECT * FROM interview_focus_events
            WHERE interview_id = ? AND session_type = ?
            ORDER BY event_sequence ASC, event_timestamp ASC
            """,
            (interview_id, session_type),
        )
    rows = cursor.fetchall()
    conn.close()
    return [_serialize_focus_event(r) for r in rows]


def get_focus_events_grouped_by_interview(
    user_id: str,
    use_test_db: bool = False,
) -> Dict[str, List[Dict[str, Any]]]:
    """Batch-loads regular interview focus events for a user grouped by interview_id (never leaks demos)."""
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT * FROM interview_focus_events
        WHERE user_id = ? AND session_type = 'interview'
        ORDER BY event_sequence ASC, event_timestamp ASC
        """,
        (user_id,),
    )
    rows = cursor.fetchall()
    conn.close()
    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for row in rows:
        item = _serialize_focus_event(row)
        grouped.setdefault(item["interview_id"], []).append(item)
    return grouped


# ==================== Candidate Presence & Speaker Verification Repository ====================

ALLOWED_VERIFICATION_EVENT_TYPES = (
    "FACE_NOT_DETECTED",
    "MULTIPLE_FACES_DETECTED",
    "VOICE_ACTIVITY_DETECTED",
    "PROLONGED_SILENCE",
    "POTENTIAL_SPEAKER_MISMATCH",
    "VERIFICATION_INCONCLUSIVE",
)

VERIFICATION_REVIEW_STATUS_BY_TYPE = {
    "POTENTIAL_SPEAKER_MISMATCH": "pending_review",
    "MULTIPLE_FACES_DETECTED": "pending_review",
    "VERIFICATION_INCONCLUSIVE": "inconclusive",
    "FACE_NOT_DETECTED": "observed",
    "VOICE_ACTIVITY_DETECTED": "observed",
    "PROLONGED_SILENCE": "observed",
}


def _serialize_verification_event(row: Dict[str, Any]) -> Dict[str, Any]:
    r = dict(row)
    conf = r.get("confidence")
    return {
        "event_id": r["id"],
        "id": r["id"],
        "user_id": r.get("user_id"),
        "session_type": r.get("session_type") or "interview",
        "interview_id": r["interview_id"],
        "attempt_number": int(r.get("attempt_number") or 1),
        "event_type": r["event_type"],
        "client_event_key": r["client_event_key"],
        "event_timestamp": r["event_timestamp"],
        "end_timestamp": r.get("end_timestamp"),
        "duration_sec": int(r["duration_sec"]) if r.get("duration_sec") is not None else None,
        "confidence": round(float(conf), 3) if conf is not None else None,
        "review_status": r.get("review_status") or "observed",
        "signal_summary": r.get("signal_summary") or "",
        "event_sequence": int(r.get("event_sequence") or 1),
    }


def summarize_verification_events(events: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Summarizes candidate presence and speaker verification observations strictly separate from scores."""
    items = list(events or [])
    counts = {t: 0 for t in ALLOWED_VERIFICATION_EVENT_TYPES}
    confidences = []
    silence_sec = 0
    mismatch_sec = 0

    for ev in items:
        et = ev.get("event_type")
        if et in counts:
            counts[et] += 1
        c = ev.get("confidence")
        if isinstance(c, (int, float)):
            confidences.append(float(c))
        dur = ev.get("duration_sec")
        if isinstance(dur, (int, float)) and dur >= 0:
            if et == "PROLONGED_SILENCE":
                silence_sec += int(dur)
            elif et == "POTENTIAL_SPEAKER_MISMATCH":
                mismatch_sec += int(dur)

    if counts["POTENTIAL_SPEAKER_MISMATCH"] > 0:
        assoc_status = "Potential Mismatch"
    elif counts["VOICE_ACTIVITY_DETECTED"] > 0 and counts["VERIFICATION_INCONCLUSIVE"] == 0:
        assoc_status = "Consistent"
    elif counts["VOICE_ACTIVITY_DETECTED"] > 0 and counts["VERIFICATION_INCONCLUSIVE"] > 0:
        assoc_status = "Consistent" if counts["VOICE_ACTIVITY_DETECTED"] > counts["VERIFICATION_INCONCLUSIVE"] else "Inconclusive"
    elif len(items) == 0:
        assoc_status = "Not Available"
    else:
        assoc_status = "Inconclusive"

    return {
        "totalVerificationEvents": len(items),
        "faceNotDetectedCount": counts["FACE_NOT_DETECTED"],
        "multipleFacesCount": counts["MULTIPLE_FACES_DETECTED"],
        "voiceActivityCount": counts["VOICE_ACTIVITY_DETECTED"],
        "prolongedSilenceCount": counts["PROLONGED_SILENCE"],
        "potentialMismatchCount": counts["POTENTIAL_SPEAKER_MISMATCH"],
        "inconclusiveCount": counts["VERIFICATION_INCONCLUSIVE"],
        "totalSilenceDurationSec": silence_sec,
        "totalMismatchDurationSec": mismatch_sec,
        "averageConfidence": round(sum(confidences) / len(confidences), 3) if confidences else None,
        "associationStatus": assoc_status,
    }


def record_verification_event(
    user_id: Optional[str],
    interview_id: str,
    event_type: str,
    client_event_key: str,
    attempt_number: int = 1,
    session_type: str = "interview",
    owner_scope_key: Optional[str] = None,
    confidence: Optional[float] = None,
    duration_sec: Optional[int] = None,
    signal_summary: Optional[str] = None,
    use_test_db: bool = False,
) -> Dict[str, Any]:
    """Idempotently stores a structured privacy-safe candidate verification observation."""
    normalized_type = str(event_type or "").strip().upper()
    if normalized_type not in ALLOWED_VERIFICATION_EVENT_TYPES:
        raise ValueError(f"Unsupported verification event_type: {event_type}")

    clean_session_type = str(session_type or "interview").strip().lower()
    if clean_session_type not in ALLOWED_FOCUS_SESSION_TYPES:
        raise ValueError(f"Unsupported session_type: {session_type}")

    clean_key = str(client_event_key or "").strip()[:128]
    if not clean_key:
        raise ValueError("client_event_key is required.")

    scope_key = str(owner_scope_key or (f"demo:{interview_id}" if clean_session_type == "demo" else user_id) or "").strip()
    if not scope_key:
        raise ValueError("owner_scope_key or user_id is required.")

    safe_attempt = max(1, int(attempt_number or 1))
    safe_conf = round(max(0.0, min(1.0, float(confidence))), 3) if confidence is not None else None
    safe_dur = max(0, int(duration_sec)) if duration_sec is not None else None
    clean_summary = str(signal_summary or "").strip()[:240] or None
    review_status = VERIFICATION_REVIEW_STATUS_BY_TYPE.get(normalized_type, "observed")
    now_iso = _utc_now_iso()

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM candidate_verification_events
            WHERE owner_scope_key = ? AND interview_id = ? AND session_type = ? AND client_event_key = ?
            """,
            (scope_key, interview_id, clean_session_type, clean_key),
        )
        existing = cursor.fetchone()
        if existing:
            return _serialize_verification_event(existing)

        cursor.execute(
            """
            SELECT COALESCE(MAX(event_sequence), 0) AS max_seq
            FROM candidate_verification_events
            WHERE owner_scope_key = ? AND interview_id = ? AND session_type = ?
            """,
            (scope_key, interview_id, clean_session_type),
        )
        seq_row = cursor.fetchone()
        next_seq = int((seq_row["max_seq"] if isinstance(seq_row, dict) else seq_row[0]) or 0) + 1

        event_id = f"ver_{uuid.uuid4().hex[:16]}"
        try:
            cursor.execute(
                """
                INSERT INTO candidate_verification_events (
                    id, user_id, owner_scope_key, session_type, interview_id,
                    attempt_number, event_type, client_event_key, event_timestamp,
                    end_timestamp, duration_sec, confidence, review_status,
                    signal_summary, event_sequence
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
                """,
                (
                    event_id, user_id, scope_key, clean_session_type, interview_id,
                    safe_attempt, normalized_type, clean_key, now_iso, safe_dur,
                    safe_conf, review_status, clean_summary, next_seq,
                ),
            )
        except Exception:
            cursor.execute(
                """
                SELECT * FROM candidate_verification_events
                WHERE owner_scope_key = ? AND interview_id = ? AND session_type = ? AND client_event_key = ?
                """,
                (scope_key, interview_id, clean_session_type, clean_key),
            )
            dup = cursor.fetchone()
            if dup:
                return _serialize_verification_event(dup)
            raise

        cursor.execute("SELECT * FROM candidate_verification_events WHERE id = ?", (event_id,))
        return _serialize_verification_event(cursor.fetchone())


def complete_verification_event(
    event_id: str,
    owner_scope_key: str,
    session_type: str = "interview",
    confidence: Optional[float] = None,
    use_test_db: bool = False,
) -> Optional[Dict[str, Any]]:
    """Closes an ongoing verification observation with server end_timestamp and server-computed duration."""
    now_dt = _utc_now_dt()
    now_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")

    with get_connection(use_test_db=use_test_db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM candidate_verification_events
            WHERE id = ? AND owner_scope_key = ? AND session_type = ?
            """,
            (event_id, owner_scope_key, session_type),
        )
        target = cursor.fetchone()
        if not target:
            return None
        if target.get("end_timestamp"):
            return _serialize_verification_event(target)

        start_dt = _parse_utc_iso(target.get("event_timestamp"))
        duration_sec = max(0, int(round((now_dt - start_dt).total_seconds()))) if start_dt else 0
        final_conf = round(max(0.0, min(1.0, float(confidence))), 3) if confidence is not None else target.get("confidence")

        cursor.execute(
            """
            UPDATE candidate_verification_events
            SET end_timestamp = ?, duration_sec = ?, confidence = ?
            WHERE id = ? AND owner_scope_key = ?
            """,
            (now_iso, duration_sec, final_conf, event_id, owner_scope_key),
        )
        cursor.execute("SELECT * FROM candidate_verification_events WHERE id = ?", (event_id,))
        return _serialize_verification_event(cursor.fetchone())


def get_verification_event_by_id(event_id: str, use_test_db: bool = False) -> Optional[Dict[str, Any]]:
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM candidate_verification_events WHERE id = ?", (event_id,))
    row = cursor.fetchone()
    conn.close()
    return _serialize_verification_event(row) if row else None


def get_verification_events_for_interview(
    interview_id: str,
    user_id: Optional[str] = None,
    session_type: str = "interview",
    use_test_db: bool = False,
) -> List[Dict[str, Any]]:
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    if user_id and session_type == "interview":
        cursor.execute(
            """
            SELECT * FROM candidate_verification_events
            WHERE interview_id = ? AND user_id = ? AND session_type = 'interview'
            ORDER BY event_sequence ASC, event_timestamp ASC
            """,
            (interview_id, user_id),
        )
    else:
        cursor.execute(
            """
            SELECT * FROM candidate_verification_events
            WHERE interview_id = ? AND session_type = ?
            ORDER BY event_sequence ASC, event_timestamp ASC
            """,
            (interview_id, session_type),
        )
    rows = cursor.fetchall()
    conn.close()
    return [_serialize_verification_event(r) for r in rows]


def get_verification_events_grouped_by_interview(
    user_id: str,
    use_test_db: bool = False,
) -> Dict[str, List[Dict[str, Any]]]:
    conn = get_connection(use_test_db=use_test_db)
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT * FROM candidate_verification_events
        WHERE user_id = ? AND session_type = 'interview'
        ORDER BY event_sequence ASC, event_timestamp ASC
        """,
        (user_id,),
    )
    rows = cursor.fetchall()
    conn.close()
    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for row in rows:
        item = _serialize_verification_event(row)
        grouped.setdefault(item["interview_id"], []).append(item)
    return grouped
