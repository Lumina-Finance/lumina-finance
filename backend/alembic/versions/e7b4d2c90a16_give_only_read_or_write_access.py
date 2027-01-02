"""Leave read and write as the only access an owner can give.

Revision ID: e7b4d2c90a16
Revises: a3e8c5d17f42
Create Date: 2027-01-01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.db.rls import apply_rls, revoke_rls

revision: str = "e7b4d2c90a16"
down_revision: str | Sequence[str] | None = "a3e8c5d17f42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_GRANT_TABLES = ("account_permissions", "budget_permissions")


def upgrade() -> None:
    """Turn access given at the admin level into write access, and drop that level.

    Postgres can't take a label out of an enum, so a new type replaces the old one
    """
    # The access rules call helpers this retires, so they are rebuilt around it
    revoke_rls(op.get_bind())

    op.execute(sa.text("ALTER TYPE permissionlevel RENAME TO permissionlevel_with_admin"))
    op.execute(sa.text("CREATE TYPE permissionlevel AS ENUM ('READ', 'WRITE')"))
    for table in _GRANT_TABLES:
        # Built only from this module's own table names, never user input
        op.execute(
            sa.text(
                f"ALTER TABLE {table} ALTER COLUMN level TYPE permissionlevel"
                " USING (CASE level::text WHEN 'ADMIN' THEN 'WRITE' ELSE level::text END)::permissionlevel"
            )
        )
    op.execute(sa.text("DROP TYPE permissionlevel_with_admin"))

    apply_rls(op.get_bind())


def downgrade() -> None:
    """Let access be given at the admin level again, without raising any back to it.

    Nothing says which write access used to be admin, so all of it stays write
    """
    op.execute(sa.text("ALTER TYPE permissionlevel ADD VALUE IF NOT EXISTS 'ADMIN'"))
