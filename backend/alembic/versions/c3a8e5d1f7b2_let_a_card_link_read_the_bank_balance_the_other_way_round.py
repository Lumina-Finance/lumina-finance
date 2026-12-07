"""let a card link read the bank balance the other way round

Revision ID: c3a8e5d1f7b2
Revises: b5e2f9a7c4d1
Create Date: 2026-12-07 00:40:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c3a8e5d1f7b2"
down_revision: str | Sequence[str] | None = "b5e2f9a7c4d1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add whether a link's bank gives what a card owes as a positive balance

    Every link that exists now reads its bank's balance as sent, as before
    """
    op.add_column(
        "bank_account_links",
        sa.Column("bank_reports_owed_as_positive", sa.Boolean(), server_default="false", nullable=False),
    )


def downgrade() -> None:
    """Drop it, so every link reads its bank's balance as sent"""
    op.drop_column("bank_account_links", "bank_reports_owed_as_positive")
