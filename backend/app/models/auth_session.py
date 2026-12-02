"""Authentication session model"""

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.types import EncryptedText


class AuthSession(Base):
    """Represents one active browser or device login session"""

    __tablename__ = "auth_sessions"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    # The linked sign-in this session signed in through, none for a password, passkey, reset, sign-up or
    # second-step sign-in. The link going away leaves the session signed in, since the person removed it
    # on purpose. Indexed so removing a link finds its sessions without reading every row
    oidc_identity_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("oidc_identities.id", ondelete="SET NULL"), index=True)

    # False only for a session from before the sign-in was recorded, whose empty link says nothing. Every
    # new session is true, so its empty link always means it came another way
    is_sign_in_recorded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")

    # The refresh token the provider issued at this session's sign-in, kept only for a provider that checks
    # access daily, since asking the provider with it is the only way to learn the person lost access. Encrypted
    # at rest so a leaked table can't act for the person at the provider, and removed with the session
    provider_refresh_token: Mapped[str | None] = mapped_column(EncryptedText)

    # When the provider last confirmed the person's access, at sign-in and then at most daily on renewal
    provider_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # Indexed so the scheduled cleanup finds expired sessions without reading every row
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
