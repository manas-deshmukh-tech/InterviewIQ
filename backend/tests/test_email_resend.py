"""Tests for Resend HTTPS email delivery and Gmail SMTP fallback."""

from pathlib import Path
import sys
from unittest.mock import MagicMock

import httpx
import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import email_service  # noqa: E402


def test_resend_otp_and_password_reset_success(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("RESEND_FROM", "InterviewIQ <noreply@interviewiq.dev>")

    calls = []

    def fake_post(url, *, headers=None, json=None, timeout=None):
        calls.append({"url": url, "headers": headers, "json": json, "timeout": timeout})
        resp = MagicMock()
        resp.status_code = 200
        return resp

    monkeypatch.setattr(email_service.httpx, "post", fake_post)

    assert email_service.send_otp_email("user@example.com", "123456", "Manas") is True
    assert email_service.send_password_reset_email("user@example.com", "654321", "Manas") is True
    assert len(calls) == 2
    assert calls[0]["url"] == "https://api.resend.com/emails"
    assert calls[0]["headers"]["Authorization"] == "Bearer re_test_key"
    assert calls[0]["json"]["to"] == ["user@example.com"]
    assert "123456" in calls[0]["json"]["text"]
    assert "654321" in calls[1]["json"]["text"]


def test_resend_http_error_and_timeout_raise_delivery_error(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")

    def fake_error_post(*args, **kwargs):
        resp = MagicMock()
        resp.status_code = 422
        return resp

    monkeypatch.setattr(email_service.httpx, "post", fake_error_post)
    with pytest.raises(email_service.SMTPDeliveryError, match="HTTP 422"):
        email_service.send_otp_email("user@example.com", "123456")

    def fake_timeout_post(*args, **kwargs):
        raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(email_service.httpx, "post", fake_timeout_post)
    with pytest.raises(email_service.SMTPDeliveryError, match="timed out"):
        email_service.send_otp_email("user@example.com", "123456")


def test_falls_back_to_gmail_smtp_when_resend_unset(monkeypatch):
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    monkeypatch.setenv("SMTP_USERNAME", "sender@gmail.com")
    monkeypatch.setenv("SMTP_PASSWORD", "app-password-1234")

    smtp_calls = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=None):
            smtp_calls.append((host, port))

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def ehlo(self):
            pass

        def starttls(self, context=None):
            pass

        def login(self, user, pw):
            smtp_calls.append(("login", user))

        def send_message(self, msg):
            smtp_calls.append(("send", msg["To"]))

    monkeypatch.setattr(email_service.smtplib, "SMTP", FakeSMTP)
    assert email_service.send_otp_email("user@example.com", "112233", "Manas") is True
    assert ("smtp.gmail.com", 587) in smtp_calls
    assert ("send", "user@example.com") in smtp_calls
