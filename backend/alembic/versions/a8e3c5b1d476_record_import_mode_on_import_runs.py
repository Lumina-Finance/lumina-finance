"""record import mode on import runs

Revision ID: a8e3c5b1d476
Revises: f2c6a8d3e714
Create Date: 2026-11-26 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a8e3c5b1d476"
down_revision: str | Sequence[str] | None = "f2c6a8d3e714"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the choice of when import rules apply that a run was opened under, empty on every run from before it"""
    op.add_column("import_runs", sa.Column("rules_mode", sa.VARCHAR(length=16), nullable=True))
    op.create_check_constraint(
        "ck_import_runs_rules_mode",
        "import_runs",
        "rules_mode IS NULL OR rules_mode IN ('manual', 'automatic', 'skip_review')",
    )


def downgrade() -> None:
    """Drop the choice a run was opened under, which only changes how a run still staged would be saved"""
    op.drop_constraint("ck_import_runs_rules_mode", "import_runs", type_="check")
    op.drop_column("import_runs", "rules_mode")
