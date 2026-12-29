"""keep what a provider says about a bank login needing the user

Revision ID: a7d3e9b2c6f4
Revises: 4f2a9c6e1d73
Create Date: 2026-12-25 17:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a7d3e9b2c6f4"
down_revision: str | Sequence[str] | None = "4f2a9c6e1d73"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the provider's message beside a link's bank sign-in mark

    A link marked before this shows the app's own wording until its next sync stores a message
    """
    op.add_column("bank_account_links", sa.Column("signin_needed_message", sa.Text(), nullable=True))


def downgrade() -> None:
    """Drop the messages, so every marked link shows the app's own wording. The marks stay"""
    op.drop_column("bank_account_links", "signin_needed_message")
