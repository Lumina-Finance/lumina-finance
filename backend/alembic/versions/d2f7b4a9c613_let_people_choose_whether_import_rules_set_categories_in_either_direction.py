"""let people choose whether import rules set categories in either direction

Revision ID: d2f7b4a9c613
Revises: a7d3e9b2c6f4
Create Date: 2026-12-23 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d2f7b4a9c613"
down_revision: str | Sequence[str] | None = "a7d3e9b2c6f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the choice of whether import rules set categories in either direction, which every existing user starts with on"""
    op.add_column("users", sa.Column("import_rules_either_direction", sa.Boolean(), server_default="true", nullable=False))


def downgrade() -> None:
    """Drop the choice of whether import rules set categories in either direction, losing any choice a user made"""
    op.drop_column("users", "import_rules_either_direction")
