"""add property and vehicle account type enum values

Revision ID: 4f2a9c6e1d73
Revises: c3d8f1a6e297
Create Date: 2026-12-16 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "4f2a9c6e1d73"
down_revision: str | Sequence[str] | None = "c3d8f1a6e297"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the property and vehicle labels to the account type enum so those accounts can be stored

    The Python AccountType enum gained both types but the database type predates them, so creating
    one fails with an invalid enum value until the labels exist
    """
    op.execute("ALTER TYPE accounttype ADD VALUE IF NOT EXISTS 'PROPERTY'")
    op.execute("ALTER TYPE accounttype ADD VALUE IF NOT EXISTS 'VEHICLE'")


def downgrade() -> None:
    """Leave the enum labels in place

    Postgres cannot drop a value from an enum type without recreating it and rewriting every column
    that references it, so the additions are intentionally not reversed
    """
