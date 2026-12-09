"""add the daily bank sync time to users

Revision ID: b5e2d8a4c1f7
Revises: c3a8e5d1f7b2
Create Date: 2026-12-08 20:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b5e2d8a4c1f7"
down_revision: str | Sequence[str] | None = "c3a8e5d1f7b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add when in the day each user's bank connections sync, starting every existing user at 6:00 PM

    Links keep the next sync already set until their next sync ends, which then sets the one after at the chosen time
    """
    op.add_column("users", sa.Column("bank_sync_time", sa.Time(), server_default="18:00", nullable=False))
    op.create_check_constraint(
        "ck_users_bank_sync_time",
        "users",
        "EXTRACT(MINUTE FROM bank_sync_time) IN (0, 30) AND EXTRACT(SECOND FROM bank_sync_time) = 0",
    )


def downgrade() -> None:
    """Drop the daily bank sync time, losing any time a user chose, so each link next syncs about a day after its last sync again"""
    op.drop_constraint("ck_users_bank_sync_time", "users", type_="check")
    op.drop_column("users", "bank_sync_time")
