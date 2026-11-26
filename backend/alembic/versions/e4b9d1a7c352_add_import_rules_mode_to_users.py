"""add import rules mode to users

Revision ID: e4b9d1a7c352
Revises: c7b2e5a9d134
Create Date: 2026-11-26 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e4b9d1a7c352"
down_revision: str | Sequence[str] | None = "c7b2e5a9d134"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the choice of when import rules apply, which every existing user starts on as automatic, the way rules applied before it"""
    op.add_column("users", sa.Column("import_rules_mode", sa.VARCHAR(length=16), server_default="automatic", nullable=False))
    op.create_check_constraint(
        "ck_users_import_rules_mode",
        "users",
        "import_rules_mode IN ('manual', 'automatic', 'skip_review')",
    )


def downgrade() -> None:
    """Drop the choice of when import rules apply, losing any choice a user made, which leaves rules applying automatically"""
    op.drop_constraint("ck_users_import_rules_mode", "users", type_="check")
    op.drop_column("users", "import_rules_mode")
