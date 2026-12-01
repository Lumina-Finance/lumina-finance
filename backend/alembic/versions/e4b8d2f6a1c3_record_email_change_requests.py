"""record email change requests

Revision ID: e4b8d2f6a1c3
Revises: c5e1a7d3f9b2
Create Date: 2026-11-30 23:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import grant_auth_table

revision: str = "e4b8d2f6a1c3"
down_revision: str | Sequence[str] | None = "c5e1a7d3f9b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the record of each account's email change requests and grant the app role

    The table starts empty, so no request made before the upgrade counts against an account's caps
    """
    op.create_table(
        "email_change_request_records",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_email_change_request_records_user_id_created_at", "email_change_request_records", ["user_id", "created_at"], unique=False
    )
    op.create_index(op.f("ix_email_change_request_records_created_at"), "email_change_request_records", ["created_at"], unique=False)

    # This table is added after the row-level security bootstrap, so grant the app role here
    grant_auth_table(op.get_bind(), "email_change_request_records")


def downgrade() -> None:
    """Remove the record of email change requests, which drops every account's counts so each can ask again at once"""
    op.drop_index(op.f("ix_email_change_request_records_created_at"), table_name="email_change_request_records")
    op.drop_index("ix_email_change_request_records_user_id_created_at", table_name="email_change_request_records")
    op.drop_table("email_change_request_records")
