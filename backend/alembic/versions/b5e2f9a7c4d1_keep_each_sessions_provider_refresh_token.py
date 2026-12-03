"""keep each session's provider refresh token

Revision ID: b5e2f9a7c4d1
Revises: d9a4c7e1b3f8
Create Date: 2026-12-01 19:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b5e2f9a7c4d1"
down_revision: str | Sequence[str] | None = "d9a4c7e1b3f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the provider refresh token a session signed in with, and when the provider last confirmed access

    Every session that exists now gets neither, so none of them is checked with its provider and each lapses
    with its own expiry as before
    """
    op.add_column("auth_sessions", sa.Column("provider_refresh_token", sa.Text(), nullable=True))
    op.add_column("auth_sessions", sa.Column("provider_checked_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    """Drop the stored provider refresh tokens and check times

    Every session stays signed in, and none is checked with its provider again. A later upgrade starts every
    session without a token
    """
    op.drop_column("auth_sessions", "provider_checked_at")
    op.drop_column("auth_sessions", "provider_refresh_token")
