"""48-hour interview recording retention, storage, and automatic cleanup."""

from __future__ import annotations

import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger("interviewiq.recordings")

RETENTION_HOURS = 48
MAX_RECORDING_BYTES = 50 * 1024 * 1024  # 50 MiB

_MIME_TO_EXT = {
    "audio/webm": ".webm",
    "audio/mp4": ".m4a",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/mpeg": ".mp3",
    "video/webm": ".webm",
    "video/mp4": ".mp4",
}


def get_recordings_dir() -> Path:
    configured = os.environ.get("INTERVIEWIQ_RECORDINGS_DIR", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()
    return (Path(__file__).resolve().parent / "storage" / "recordings").resolve()


def _utc_now(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


def _format_iso(dt: datetime) -> str:
    return _utc_now(dt).isoformat()


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def _safe_filename_part(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(value or "rec")).strip("._")
    return cleaned[:48] or "rec"


def is_recording_expired(row: Optional[Dict[str, Any]], now: Optional[datetime] = None) -> bool:
    if not row:
        return True
    status = str(row.get("status") or "").lower()
    if status != "available":
        return True
    expires_at = _parse_iso(row.get("expires_at"))
    if expires_at is None:
        return True
    return _utc_now(now) >= expires_at


def save_recording_file(
    conn: Any,
    *,
    user_id: str,
    interview_id: str,
    content_bytes: bytes,
    mime_type: str = "audio/webm",
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    if not content_bytes:
        raise ValueError("Recording file is empty.")
    if len(content_bytes) > MAX_RECORDING_BYTES:
        raise ValueError("Recording file exceeds maximum allowed size (50 MiB).")

    created_dt = _utc_now(now)
    expires_dt = created_dt + timedelta(hours=RETENTION_HOURS)
    recording_id = f"rec_{uuid.uuid4().hex[:16]}"
    normalized_mime = (mime_type or "audio/webm").split(";")[0].strip().lower()
    ext = _MIME_TO_EXT.get(normalized_mime, ".webm")

    recordings_dir = get_recordings_dir()
    recordings_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{_safe_filename_part(user_id)}_{_safe_filename_part(interview_id)}_{recording_id}{ext}"
    file_path = recordings_dir / filename
    file_path.write_bytes(content_bytes)

    created_iso = _format_iso(created_dt)
    expires_iso = _format_iso(expires_dt)

    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO interview_recordings (
                id, interview_id, user_id, storage_path, mime_type, file_size,
                status, created_at, expires_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                recording_id,
                interview_id,
                user_id,
                str(file_path),
                normalized_mime,
                len(content_bytes),
                "available",
                created_iso,
                expires_iso,
                None,
            ),
        )
        conn.commit()
    except Exception:
        try:
            if file_path.exists():
                file_path.unlink()
        except OSError:
            pass
        raise

    return {
        "id": recording_id,
        "interviewId": interview_id,
        "userId": user_id,
        "mimeType": normalized_mime,
        "fileSize": len(content_bytes),
        "status": "available",
        "createdAt": created_iso,
        "expiresAt": expires_iso,
        "deletedAt": None,
    }


def _row_to_dict(row: Any) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    if isinstance(row, dict):
        return dict(row)
    return dict(row._mapping)


def get_recording_by_id(conn: Any, recording_id: str) -> Optional[Dict[str, Any]]:
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT id, interview_id, user_id, storage_path, mime_type, file_size,
               status, created_at, expires_at, deleted_at
        FROM interview_recordings
        WHERE id = ?
        """,
        (recording_id,),
    )
    return _row_to_dict(cursor.fetchone())


def get_recording_by_interview(conn: Any, interview_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    cursor = conn.cursor()
    cursor.execute(
        """
        SELECT id, interview_id, user_id, storage_path, mime_type, file_size,
               status, created_at, expires_at, deleted_at
        FROM interview_recordings
        WHERE interview_id = ? AND user_id = ?
        ORDER BY created_at DESC
        LIMIT 1
        """,
        (interview_id, user_id),
    )
    return _row_to_dict(cursor.fetchone())


def serialize_recording_metadata(row: Optional[Dict[str, Any]], now: Optional[datetime] = None) -> Optional[Dict[str, Any]]:
    if not row:
        return None
    expired = is_recording_expired(row, now=now)
    storage_path = row.get("storage_path")
    file_exists = bool(storage_path and os.path.isfile(storage_path))
    effective_status = "expired" if (expired or not file_exists) else "available"
    return {
        "id": row["id"],
        "interviewId": row["interview_id"],
        "status": effective_status,
        "mimeType": row.get("mime_type"),
        "fileSize": row.get("file_size"),
        "createdAt": row.get("created_at"),
        "expiresAt": row.get("expires_at"),
        "deletedAt": row.get("deleted_at"),
        "downloadUrl": f"/api/recordings/{row['id']}/download" if effective_status == "available" else None,
    }


def cleanup_expired_recordings(
    db_factory: Callable[[], Any],
    *,
    now: Optional[datetime] = None,
    remove_fn: Callable[[str], None] = os.remove,
) -> Dict[str, int]:
    """Delete expired recording files from disk and mark metadata expired.

    Idempotent: safe to run repeatedly. If file deletion fails with an OSError
    other than FileNotFoundError, the row is NOT marked expired so it will be
    retried on the next run.
    """
    current_dt = _utc_now(now)
    current_iso = _format_iso(current_dt)
    summary = {"checked": 0, "expired": 0, "missing_files": 0, "errors": 0}

    conn = db_factory()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, storage_path, status, expires_at
            FROM interview_recordings
            WHERE status = 'available'
            """
        )
        rows = cursor.fetchall()

        for raw_row in rows:
            row = _row_to_dict(raw_row)
            if not row or not is_recording_expired(row, now=current_dt):
                continue

            summary["checked"] += 1
            storage_path = row.get("storage_path")

            if storage_path:
                try:
                    if os.path.exists(storage_path):
                        remove_fn(storage_path)
                    else:
                        summary["missing_files"] += 1
                except FileNotFoundError:
                    summary["missing_files"] += 1
                except OSError as exc:
                    summary["errors"] += 1
                    logger.warning("Failed to delete expired recording %s (%s): %s", row["id"], storage_path, exc)
                    continue
            else:
                summary["missing_files"] += 1

            cursor.execute(
                """
                UPDATE interview_recordings
                SET status = 'expired',
                    storage_path = NULL,
                    deleted_at = ?
                WHERE id = ? AND status = 'available'
                """,
                (current_iso, row["id"]),
            )
            conn.commit()
            summary["expired"] += 1
    except Exception as exc:
        logger.warning("Recording cleanup cycle failed: %s", exc)
        summary["errors"] += 1
    finally:
        try:
            conn.close()
        except Exception:
            pass

    return summary
