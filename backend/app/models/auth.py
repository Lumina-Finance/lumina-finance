"""Authentication identity and credential models"""

import uuid
from datetime import datetime

from sqlalchemy import (
    VARCHAR,
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import AuthProvider, Base
from app.models.types import EncryptedText


class AuthIdentity(Base):
    """Links a user to an authentication provider. Supports multiple providers per user."""

    __tablename__ = "auth_identities"
    __table_args__ = (UniqueConstraint("user_id", "auth_provider", name="uq_auth_identity_user_provider"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    auth_provider: Mapped[AuthProvider] = mapped_column(nullable=False)
    email_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PasswordCredential(Base):
    """Stores password hashes. One-to-one with users (only exists when auth provider is password)."""

    __tablename__ = "password_credentials"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    password_algo: Mapped[str] = mapped_column(VARCHAR(32), nullable=False)  # e.g., "argon2id"
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class LoginLockout(Base):
    """Counts sign-in attempts per email and per bucket, whether or not an account has that email

    The bucket says who sent the attempt: a browser that has signed in to the address, one session
    stepping up, or everyone else together as the empty bucket. Each bucket counts and locks on its own,
    so a stranger's guesses lock only the shared bucket. Each attempt is counted before it is checked
    and a right answer gives its place back, so what remains is the wrong answers. The email and the
    bucket are kept only as keyed hashes, so the records of addresses nobody registered hold no
    personal data. A row exists from the first attempt until a completed sign-in in its bucket, a
    password change or reset, a confirmed email change, or the scheduled cleanup removes it
    """

    __tablename__ = "login_lockouts"

    email_hash: Mapped[str] = mapped_column(VARCHAR(64), primary_key=True)
    bucket_hash: Mapped[str] = mapped_column(VARCHAR(64), primary_key=True)
    failed_attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # Non-null = temporarily locked
    last_failed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)  # Lets cleanup drop idle rows


class TotpCredential(Base):
    """Stores a user's TOTP secret encrypted at rest, one-to-one and pending until confirmed"""

    __tablename__ = "totp_credentials"

    # Holds only staged authenticators, so the scheduled cleanup finds the expired ones without reading confirmed ones
    __table_args__ = (Index("ix_totp_credentials_staged_created_at", "created_at", postgresql_where=text("confirmed_at IS NULL")),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    secret_encrypted: Mapped[str] = mapped_column(EncryptedText, nullable=False)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # Non-null once a code is verified

    # Highest TOTP time step already accepted, so a code cannot be replayed within its validity window
    last_used_step: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class RecoveryCode(Base):
    """Stores one-time 2FA recovery codes as hashes, deleted when redeemed"""

    __tablename__ = "recovery_codes"

    # Holds only staged codes, so the scheduled cleanup finds the expired ones without reading active ones
    __table_args__ = (Index("ix_recovery_codes_pending_created_at", "created_at", postgresql_where=text("pending IS TRUE")),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    # Only the hash is stored so a leaked table cannot be used as a second factor
    code_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)

    # Staged at enrolment confirmation and promoted on completion, so a current batch keeps working
    # until the user acknowledges the new one
    pending: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class PasswordResetToken(Base):
    """Stores single-use password reset tokens as hashes, scoped per user and expiring

    Every reset request stores exactly one row, so the time a request takes does not tell an account
    apart. A request with a reset due stores a live token. Any other request, including one for an
    email with no account, stores a row already used and expired that names no user, so it never
    counts toward the daily limit, can never be redeemed, and records nothing about any account.
    """

    __tablename__ = "password_reset_tokens"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)

    # Null on every row that sent nothing, so nothing records that an account was asked about
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)

    # Only the hash is stored so a leaked table cannot be used to reset accounts
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # Non-null once redeemed

    # Set as the link's send starts. A live link still null after the send's grace is one whose request
    # was cut off, so the next request deletes it and it never blocks or counts toward the limit, unless
    # its send is still queued in this process
    emailed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Indexed because the scheduled cleanup prunes by age, and requests for any email add rows
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)


class EmailChangeRequest(Base):
    """Holds a signed-in user's one pending request to change their email address, until it is confirmed or expires

    Each stored piece has a use. The address typed is kept because applying the change needs it, and
    nothing else knows it until the link is opened. The token is kept as a hash only, so a leaked table
    cannot confirm a change. The expiry limits how long the link works. The link claiming the row
    deletes it, a newer request overwrites it, a change that ends the account's sessions for its
    protection, such as a new password, deletes it while its link still works, and the scheduled cleanup deletes it once it has expired, so an
    expired address stays stored until that cleanup runs. A request for an address another account uses
    stores a row too, so the request does the same work whether or not the address is taken
    """

    __tablename__ = "email_change_requests"
    __table_args__ = (UniqueConstraint("user_id", name="uq_email_change_requests_user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    new_email: Mapped[str] = mapped_column(VARCHAR(254), nullable=False)

    # Only the hash is stored so a leaked table cannot be used to change an account's address
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)

    # Indexed so the scheduled cleanup finds expired requests without reading every row
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class EmailChangeRequestRecord(Base):
    """Records when an account asked for an email change, so the daily and 30-day caps can count its requests

    The pending request is overwritten by the next one, so each request also leaves a record here. Only
    the account and the time are kept, never the address asked for. A record lasts 30 days, the longest
    window a cap counts over, then the scheduled cleanup removes it
    """

    __tablename__ = "email_change_request_records"

    # Leads with the account, since every cap reads one account's records within a window
    __table_args__ = (Index("ix_email_change_request_records_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)

    # Indexed so the scheduled cleanup finds records past 30 days without reading every account's
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)


class SignupEmailSend(Base):
    """Records one sign-up request for an address, so a rolling-day cap on its emails can count them

    A registered address is recorded too, though nothing is sent to it, so both requests do the same
    work. The address is kept only as a keyed hash, since the log holds addresses of people who never
    registered. A row lasts a day, then the next sign-up request for the same address or the scheduled
    cleanup removes it.
    """

    __tablename__ = "signup_email_sends"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email_hash: Mapped[str] = mapped_column(VARCHAR(64), nullable=False, index=True)

    # Indexed so the scheduled cleanup finds records past the day without reading every address's
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)


class MfaChallenge(Base):
    """Stores single-use second-factor challenges issued after a verified first step, keyed by jti and expiring"""

    __tablename__ = "mfa_challenges"

    jti: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    # The purpose scopes a challenge to the flow that issued it, so one flow cannot spend another's
    purpose: Mapped[str] = mapped_column(nullable=False, server_default="login")

    # Indexed so the scheduled cleanup finds expired challenges without reading every row
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class WebauthnCredential(Base):
    """Stores a registered passkey: the public key and signature counter used to verify assertions"""

    __tablename__ = "webauthn_credentials"

    # Holds only staged passkeys, so the scheduled cleanup finds the expired ones without reading confirmed ones
    __table_args__ = (Index("ix_webauthn_credentials_staged_created_at", "created_at", postgresql_where=text("confirmed_at IS NULL")),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    # Raw WebAuthn credential id the authenticator returns, the lookup key during authentication
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)  # COSE public key, not secret

    # Advanced on each use to detect a cloned authenticator replaying an old signature
    sign_count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    transports: Mapped[str | None] = mapped_column(Text)  # comma-separated transport hints for the next prompt
    name: Mapped[str] = mapped_column(VARCHAR(100), nullable=False)  # user-facing label

    # Null while a first passkey is staged, so it counts as a usable factor and can sign in only once
    # the shared recovery codes issued alongside it have been acknowledged
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class WebauthnChallenge(Base):
    """Stores a single-use, short-lived passkey ceremony challenge keyed by its random value"""

    __tablename__ = "webauthn_challenges"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    challenge: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, unique=True)

    # Null for a usernameless authentication ceremony, where the user is only known once the assertion resolves
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    purpose: Mapped[str] = mapped_column(VARCHAR(20), nullable=False)  # registration or authentication

    # Indexed so the scheduled cleanup finds expired challenges without reading every row
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
