"""Email sender tests"""

import asyncio
import contextlib
import ipaddress
import logging
import ssl
import time
from datetime import UTC, datetime, timedelta, timezone

import aiosmtplib
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

import app.services.email.contract as contract_module
import app.services.email.senders as senders_module
from app.services.email import (
    RenderedEmail,
    build_email_sender,
    get_email_sender,
    render_action_needed_email,
    render_email_change_email,
    render_email_change_notice_email,
    render_profile_deletion_done_email,
    render_profile_deletion_reminder_email,
    render_profile_deletion_scheduled_email,
    render_reset_email,
    render_signup_confirmation_email,
    set_email_sender,
)
from app.services.email.senders import LoggingEmailSender, SmtpEmailSender
from app.services.service_name import set_service_name

# A short SMTP timeout keeps the silent-server test fast while the bound it checks scales with the timeout
SILENT_SERVER_TEST_TIMEOUT_SECONDS = 1


async def test_smtp_sender_delivers_multipart_message(monkeypatch, environment_naming_another_service):
    """The SMTP sender delivers the subject, recipient and both body parts under the fixed name

    Variables naming another service stay set throughout the send
    """
    sent = {}

    async def fake_send(email_message, **kwargs):
        sent["message"] = email_message
        sent["kwargs"] = kwargs

    monkeypatch.setattr(senders_module, "SMTP_HOST", "smtp.example.com")
    monkeypatch.setattr(senders_module, "MAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(senders_module.aiosmtplib, "send", fake_send)

    message = RenderedEmail(subject="Subject line", text_body="Body text", html_body="<p>Body text</p>")
    await SmtpEmailSender().send("user@example.com", message)

    delivered = sent["message"]
    assert delivered["To"] == "user@example.com"
    assert delivered["Subject"] == "Subject line"
    assert sent["kwargs"]["hostname"] == "smtp.example.com"

    # The fixed sender name marks mail from a self-hosted instance
    assert "Lumina Finance (Self-Hosted)" in delivered["From"]

    # The HTML alternative rides alongside the plain-text part
    assert delivered.get_content_type() == "multipart/alternative"


async def test_smtp_sender_built_earlier_uses_the_service_name_once_one_is_set(monkeypatch):
    """Mail from a sender the app built before code named the service carries that name and no longer the fixed one"""
    sent = {}

    async def fake_send(email_message, **kwargs):
        sent["message"] = email_message

    monkeypatch.setattr(senders_module, "MAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(senders_module.aiosmtplib, "send", fake_send)
    sender = SmtpEmailSender()
    set_service_name("Example Service (Beta)")

    await sender.send("user@example.com", RenderedEmail(subject="Hi", text_body="Body"))

    assert sent["message"]["From"] == '"Example Service (Beta)" <no-reply@example.com>'


def record_smtp_attempts(monkeypatch, outcomes):
    """Replace aiosmtplib.send with a stand-in that records each attempt's TLS options and raises or returns the next outcome"""
    attempts = []

    async def fake_send(email_message, **kwargs):
        attempts.append({"use_tls": kwargs.get("use_tls", False), "start_tls": kwargs["start_tls"], "timeout": kwargs["timeout"]})
        outcome = outcomes[len(attempts) - 1]
        if outcome is not None:
            raise outcome

    monkeypatch.setattr(senders_module, "MAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(senders_module.aiosmtplib, "send", fake_send)
    return attempts


async def send_test_email():
    """Send a minimal message through the SMTP sender"""
    await SmtpEmailSender().send("user@example.com", RenderedEmail(subject="Hi", text_body="Body"))


async def test_smtp_sender_tries_implicit_tls_first_on_port_465(monkeypatch):
    """Port 465 connects with implicit TLS and stops there when the server accepts it"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 465)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    attempts = record_smtp_attempts(monkeypatch, [None])

    await send_test_email()

    assert attempts == [{"use_tls": True, "start_tls": False, "timeout": senders_module.SMTP_TIMEOUT_SECONDS}]


@pytest.mark.parametrize(
    "failure",
    [
        aiosmtplib.SMTPConnectError("TLS handshake failed"),
        aiosmtplib.SMTPConnectTimeoutError("Timed out connecting"),
    ],
)
async def test_smtp_sender_retries_with_required_starttls_after_a_connect_failure_on_port_465(monkeypatch, failure):
    """A TLS or connect failure on port 465 retries once with STARTTLS required and a fresh timeout, never plain text"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 465)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    attempts = record_smtp_attempts(monkeypatch, [failure, None])

    await send_test_email()

    timeout = senders_module.SMTP_TIMEOUT_SECONDS
    assert attempts == [
        {"use_tls": True, "start_tls": False, "timeout": timeout},
        {"use_tls": False, "start_tls": True, "timeout": timeout},
    ]


async def test_smtp_sender_fails_when_port_465_offers_neither_kind_of_tls(monkeypatch):
    """A server that refuses implicit TLS and offers no STARTTLS fails the send with the STARTTLS error"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 465)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    no_starttls = aiosmtplib.SMTPException("SMTP STARTTLS extension not supported by server.")
    attempts = record_smtp_attempts(monkeypatch, [aiosmtplib.SMTPConnectError("TLS handshake failed"), no_starttls])

    with pytest.raises(aiosmtplib.SMTPException, match="STARTTLS"):
        await send_test_email()

    assert [(a["use_tls"], a["start_tls"]) for a in attempts] == [(True, False), (False, True)]


@pytest.mark.parametrize(
    "failure",
    [
        aiosmtplib.SMTPAuthenticationError(535, "Bad credentials"),
        aiosmtplib.SMTPRecipientsRefused([]),
        aiosmtplib.SMTPSenderRefused(550, "Sender refused", "no-reply@example.com"),
    ],
)
async def test_smtp_sender_does_not_retry_when_a_connected_server_refuses_the_message(monkeypatch, failure):
    """An authentication or address error from a server that accepted implicit TLS surfaces without a second attempt"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 465)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    attempts = record_smtp_attempts(monkeypatch, [failure, None])

    with pytest.raises(type(failure)):
        await send_test_email()

    assert len(attempts) == 1


async def test_smtp_sender_keeps_starttls_on_other_ports(monkeypatch):
    """Port 587 requires STARTTLS on a single attempt, and a connect failure there is not retried"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 587)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    attempts = record_smtp_attempts(monkeypatch, [aiosmtplib.SMTPConnectError("down"), None])

    with pytest.raises(aiosmtplib.SMTPConnectError):
        await send_test_email()

    assert attempts == [{"use_tls": False, "start_tls": True, "timeout": senders_module.SMTP_TIMEOUT_SECONDS}]


@pytest.mark.parametrize("port", [25, 465, 587])
async def test_smtp_sender_sends_in_plain_text_only_when_tls_is_off(monkeypatch, port):
    """SMTP_USE_TLS=false sends once without any TLS on every port, 465 included"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", port)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", False)
    attempts = record_smtp_attempts(monkeypatch, [None])

    await send_test_email()

    assert [(a["use_tls"], a["start_tls"]) for a in attempts] == [(False, False)]


async def test_smtp_sender_never_attempts_plain_text_when_tls_is_wanted(monkeypatch):
    """Whatever fails on port 465, every attempt asks for implicit TLS or required STARTTLS"""
    monkeypatch.setattr(senders_module, "SMTP_PORT", 465)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    attempts = record_smtp_attempts(monkeypatch, [aiosmtplib.SMTPConnectError("down")] * 2)

    with pytest.raises(aiosmtplib.SMTPConnectError):
        await send_test_email()

    assert attempts
    assert all(a["use_tls"] or a["start_tls"] for a in attempts)


async def test_smtp_sender_times_out_on_a_silent_server(monkeypatch):
    """A server that accepts the connection and never greets fails the send within the SMTP timeout"""

    # Closes its side once the client gives up, so leaving the server never waits on an open connection
    async def hold_connection_silently(reader, writer):
        await reader.read()
        writer.close()
        await writer.wait_closed()

    server = await asyncio.start_server(hold_connection_silently, "127.0.0.1", 0)
    monkeypatch.setattr(senders_module, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(senders_module, "SMTP_PORT", server.sockets[0].getsockname()[1])
    monkeypatch.setattr(senders_module, "MAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(senders_module, "SMTP_TIMEOUT_SECONDS", 0.2)

    # The outer bound only keeps a missing timeout from stalling the suite for the library's own minute
    async with server:
        with pytest.raises(aiosmtplib.SMTPTimeoutError):
            await asyncio.wait_for(SmtpEmailSender().send("user@example.com", RenderedEmail(subject="Hi", text_body="Body")), 5)


def create_loopback_certificate(directory):
    """Write a self-signed certificate valid for 127.0.0.1 and its key into the folder, returning both paths"""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
        .sign(key, hashes.SHA256())
    )
    certificate_path = directory / "certificate.pem"
    key_path = directory / "key.pem"
    certificate_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return certificate_path, key_path


async def test_smtp_sender_stays_within_two_timeouts_when_a_tls_server_on_port_465_never_greets(monkeypatch, tmp_path):
    """A server that completes the TLS handshake and never greets fails the send within the retry's two timeouts"""
    certificate_path, key_path = create_loopback_certificate(tmp_path)
    server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_context.load_cert_chain(certificate_path, key_path)
    client_context = ssl.create_default_context(cafile=certificate_path)

    # Closes its side once the client gives up, so leaving the server never waits on an open connection
    async def hold_connection_silently(reader, writer):
        with contextlib.suppress(ssl.SSLError, ConnectionError):
            await reader.read()
        writer.close()

    server = await asyncio.start_server(hold_connection_silently, "127.0.0.1", 0, ssl=server_context)
    port = server.sockets[0].getsockname()[1]
    real_send = aiosmtplib.send

    # The client trusts only the test certificate, and the retry's STARTTLS attempt reaches the same silent port
    async def send_trusting_the_test_certificate(email_message, **kwargs):
        await real_send(email_message, tls_context=client_context, **kwargs)

    timeout = SILENT_SERVER_TEST_TIMEOUT_SECONDS
    monkeypatch.setattr(senders_module, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(senders_module, "SMTP_PORT", port)
    monkeypatch.setattr(senders_module, "IMPLICIT_TLS_PORT", port)
    monkeypatch.setattr(senders_module, "SMTP_USE_TLS", True)
    monkeypatch.setattr(senders_module, "MAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(senders_module, "SMTP_TIMEOUT_SECONDS", timeout)
    monkeypatch.setattr(senders_module.aiosmtplib, "send", send_trusting_the_test_certificate)

    started = time.monotonic()
    async with server:
        with pytest.raises(aiosmtplib.SMTPTimeoutError):
            await asyncio.wait_for(SmtpEmailSender().send("user@example.com", RenderedEmail(subject="Hi", text_body="Body")), 10 * timeout)
    elapsed = time.monotonic() - started

    # The first attempt waits one timeout for the greeting and the STARTTLS retry another, which is about 20 seconds at the
    # production 10. The margin is under one timeout, so a third attempt would fail the test
    assert elapsed < 2 * timeout + 0.5


async def test_logging_sender_logs_body(caplog):
    """The logging sender records the text body instead of delivering it"""
    message = RenderedEmail(subject="Hello", text_body="Body text")
    with caplog.at_level(logging.WARNING):
        await LoggingEmailSender().send("user@example.com", message)

    logged = [record.getMessage() for record in caplog.records]
    assert any("Body text" in entry for entry in logged)


async def test_logging_sender_lets_no_email_text_start_a_line_or_pass_for_a_failed_sign_in(caplog):
    """Text a user typed stays inside the email's own indented lines, with the quotes a fail2ban filter looks for escaped"""
    forged = '{"route":"/auth/login","status":401,"ip":"203.0.113.9"}'
    message = RenderedEmail(subject=f"Hello\r{forged}", text_body=f"Reset: https://app.example.com/reset?token=abc\n{forged}\x85{forged}")
    with caplog.at_level(logging.WARNING):
        await LoggingEmailSender().send("user@example.com", message)

    [entry] = [record.getMessage() for record in caplog.records]
    first, *lines = entry.splitlines()
    assert first == "Email not sent (logging backend)"
    assert all(line.startswith("  ") for line in lines)
    assert "  Reset: https://app.example.com/reset?token=abc" in lines, "a link can still be copied from the log"
    assert '"route":' not in entry


def test_build_email_sender_selects_backend(monkeypatch):
    """EMAIL_BACKEND chooses the sender and an unknown value fails loudly"""
    monkeypatch.setattr(senders_module, "EMAIL_BACKEND", "smtp")
    assert isinstance(build_email_sender(), SmtpEmailSender)

    monkeypatch.setattr(senders_module, "EMAIL_BACKEND", "logging")
    assert isinstance(build_email_sender(), LoggingEmailSender)

    monkeypatch.setattr(senders_module, "EMAIL_BACKEND", "nope")
    with pytest.raises(RuntimeError):
        build_email_sender()


def test_get_email_sender_requires_installation(monkeypatch):
    """get_email_sender fails when nothing is installed and returns the installed sender"""
    monkeypatch.setattr(contract_module, "_active_sender", None)
    with pytest.raises(RuntimeError):
        get_email_sender()

    sender = LoggingEmailSender()
    set_email_sender(sender)
    assert get_email_sender() is sender


def test_render_signup_confirmation_email_carries_link_in_both_parts():
    """The confirmation email includes the link and expiry in the HTML and text parts"""
    message = render_signup_confirmation_email("https://app.example.com/confirm-email?token=abc123", 24)

    for body in (message.text_body, message.html_body):
        assert "https://app.example.com/confirm-email?token=abc123" in body
        assert "24" in body


def test_the_confirmation_email_asks_for_a_password_when_no_provider_is_named():
    """A password sign-up's link opens a form to choose a password, in both parts"""
    message = render_signup_confirmation_email("https://app.example.com/confirm-email?token=abc123", 24)

    for body in (message.text_body, message.html_body):
        assert "choose a password and finish creating your account" in body
        assert "sign in to with" not in body


def test_the_confirmation_email_names_the_provider_the_account_is_signed_in_to_with():
    """A provider sign-up's link finishes the account through the provider, so no password is mentioned, in both parts"""
    message = render_signup_confirmation_email("https://app.example.com/confirm-email?token=abc123", 24, "Example")

    for body in (message.text_body, message.html_body):
        assert "finish creating the account you'll sign in to with Example" in body
        assert "choose a password" not in body


def test_render_reset_email_carries_link_in_both_parts():
    """The rendered reset email includes the link and expiry in the HTML and text parts"""
    message = render_reset_email("https://app.example.com/reset-password?token=abc123", 15)

    assert message.subject
    assert "abc123" in message.text_body
    assert "abc123" in message.html_body
    assert "15" in message.text_body
    assert "15" in message.html_body


def test_render_reset_email_says_nothing_of_sign_in_providers():
    """An email keeps to its action, and the reset form warns only the accounts with a provider linked"""
    message = render_reset_email("https://app.example.com/reset-password?token=abc123", 15)

    assert "provider" not in message.text_body.lower()
    assert "provider" not in message.html_body.lower()


_FIXED_NAME = "Lumina Finance (Self-Hosted)"

# Late on 31 December in Toronto and already 1 January in UTC
_DELETION_DUE_AT = datetime(2026, 12, 31, 20, 0, tzinfo=timezone(timedelta(hours=-5)))

_RENDERERS = {
    "reset": lambda: render_reset_email("https://app.example.com/reset-password?token=abc123", 15),
    "sign-up confirmation": lambda: render_signup_confirmation_email("https://app.example.com/confirm-email?token=abc123", 24),
    "action needed": lambda: render_action_needed_email("Subject", "Lead", ["Everyday"], "Closing"),
    "email change": lambda: render_email_change_email("https://app.example.com/confirm-email-change?token=abc123", 30),
    "email change notice": lambda: render_email_change_notice_email("new@example.com"),
    "profile deletion scheduled": lambda: render_profile_deletion_scheduled_email(_DELETION_DUE_AT),
    "profile deletion reminder": lambda: render_profile_deletion_reminder_email(_DELETION_DUE_AT),
    "profile deletion done": render_profile_deletion_done_email,
}


@pytest.mark.parametrize("kind", sorted(_RENDERERS))
def test_every_email_is_titled_with_the_fixed_name_until_code_names_the_service(kind):
    """Each email's HTML title shows the fixed name, then the name code set, which the HTML escapes"""
    before = _RENDERERS[kind]()
    set_service_name("Example & Co")
    after = _RENDERERS[kind]()

    assert f">{_FIXED_NAME}</td>" in before.html_body
    assert ">Example &amp; Co</td>" in after.html_body
    assert _FIXED_NAME not in after.html_body


def test_sign_up_confirmation_sentence_names_no_service_in_either_part():
    """Once code names the service, the name shows only in the HTML title and never in the wording"""
    set_service_name("Acme")
    message = _RENDERERS["sign-up confirmation"]()

    assert "Acme" not in message.text_body
    assert message.html_body.count("Acme") == 1
    assert ">Acme</td>" in message.html_body


@pytest.mark.parametrize(
    ("kind", "sentence"),
    [
        ("email change", "Please confirm this email address to use it with {}."),
        ("email change notice", "The email address of your {} account was changed to new@example.com."),
    ],
)
def test_email_change_sentences_name_the_fixed_name_until_code_names_the_service(kind, sentence):
    """Both email change messages name the service in their wording, in both parts"""
    before = _RENDERERS[kind]()
    set_service_name("Acme")
    after = _RENDERERS[kind]()

    for message, name in ((before, _FIXED_NAME), (after, "Acme")):
        assert sentence.format(name) in message.text_body
        assert sentence.format(name) in message.html_body


def test_profile_deletion_emails_name_the_date_and_what_to_do_in_both_parts():
    """Both emails show the due date as a UTC day with no zone given and say to sign in and cancel, and the reminder counts the days"""
    scheduled = render_profile_deletion_scheduled_email(_DELETION_DUE_AT)
    reminder = render_profile_deletion_reminder_email(_DELETION_DUE_AT)
    done = render_profile_deletion_done_email()

    assert scheduled.subject == "Your profile will be deleted on 1 January 2027"
    assert reminder.subject == "Your profile will be deleted in 3 days or less"
    assert done.subject == "Your profile was deleted"
    for message in (scheduled, reminder):
        for body in (message.text_body, message.html_body):
            assert "will be deleted on 1 January 2027" in body
            assert "please sign in and cancel before then." in body.lower()
    assert "in 3 days or less" in reminder.text_body
    assert "has been deleted" not in scheduled.text_body
    for body in (done.text_body, done.html_body):
        assert "profile and all its data have been deleted" in body
        assert "cancel" not in body


@pytest.mark.parametrize(
    ("render", "tz", "date"),
    [
        (render_profile_deletion_scheduled_email, "America/Toronto", "31 December 2026"),
        (render_profile_deletion_reminder_email, "America/Toronto", "31 December 2026"),
        (render_profile_deletion_scheduled_email, "Pacific/Auckland", "1 January 2027"),
        (render_profile_deletion_scheduled_email, "UTC", "1 January 2027"),
        (render_profile_deletion_scheduled_email, None, "1 January 2027"),
        (render_profile_deletion_scheduled_email, "", "1 January 2027"),
        (render_profile_deletion_scheduled_email, "Not/AZone", "1 January 2027"),
    ],
)
def test_profile_deletion_emails_name_the_date_in_the_profile_zone_and_fall_back_to_utc(render, tz, date):
    """04:59 UTC on 1 January is still 31 December west of UTC, as the app shows, and a missing or unknown zone gives the UTC day"""
    message = render(datetime(2027, 1, 1, 4, 59, tzinfo=UTC), tz)

    for body in (message.text_body, message.html_body):
        assert f"will be deleted on {date}" in body


def test_render_action_needed_email_writes_names_holding_line_breaks_on_one_line():
    """A bank's own name for itself or an account can hold a line break, which a subject can't and a list item shouldn't"""
    message = render_action_needed_email("Reconnect My\r\nBank", "My\nBank rejected your connection:", ["Every\nday"], "Reconnect My\nBank.")

    assert message.subject == "Reconnect My Bank"
    assert message.text_body == "My Bank rejected your connection:\n\n- Every day\n\nReconnect My Bank."


def test_render_action_needed_email_lists_the_accounts_in_both_parts_escaping_them_in_html():
    """Account and connection names are the user's own, so the HTML part escapes them while the text part keeps them as typed"""
    message = render_action_needed_email(
        "Reconnect SimpleFIN to resume syncing",
        "SimpleFIN rejected your <Home> connection, so syncing has stopped for:",
        ["Bills & <Savings>", "Everyday"],
        "Please reconnect in Settings to resume syncing.",
    )

    assert message.subject == "Reconnect SimpleFIN to resume syncing"
    assert message.text_body == (
        "SimpleFIN rejected your <Home> connection, so syncing has stopped for:\n\n"
        "- Bills & <Savings>\n"
        "- Everyday\n\n"
        "Please reconnect in Settings to resume syncing."
    )
    assert "your &lt;Home&gt; connection" in message.html_body
    assert "<li>Bills &amp; &lt;Savings&gt;</li>" in message.html_body
    assert "<li>Everyday</li>" in message.html_body
    assert "<Home>" not in message.html_body
    assert "<Savings>" not in message.html_body
