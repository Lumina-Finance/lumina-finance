"""keep which account was made from a bank account that bank sync can't link

Revision ID: 8d1b6e3f9a24
Revises: d2f7b4a9c613
Create Date: 2026-12-23 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import secure_registered_table

revision: str = "8d1b6e3f9a24"
down_revision: str | Sequence[str] | None = "d2f7b4a9c613"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "bank_external_accounts"
_COLUMN = "set_up_account_id"
_FOREIGN_KEY = "bank_external_accounts_set_up_account_id_fkey"
_INDEX = "ix_bank_external_accounts_set_up_account_id"


def upgrade() -> None:
    """Add the account each bank account was set up as, empty for every bank account listed so far

    The table holds a few rows per connection, so building the index in place holds its lock briefly.
    The write rule of the table's policy also has to see the account, so the policy is replaced with it
    """
    op.add_column(_TABLE, sa.Column(_COLUMN, sa.Uuid(), nullable=True))
    op.create_foreign_key(_FOREIGN_KEY, _TABLE, "accounts", [_COLUMN], ["id"], ondelete="SET NULL")
    op.create_index(_INDEX, _TABLE, [_COLUMN])

    op.execute(sa.text(f"DROP POLICY {_TABLE}_access ON public.{_TABLE}"))
    secure_registered_table(op.get_bind(), _TABLE)


def downgrade() -> None:
    """Drop the column and the part of the policy naming it

    Every account made from a bank account stays. Which bank account each came from is lost, so after
    upgrading again the table offers those bank accounts once more
    """
    op.execute(sa.text(f"DROP POLICY {_TABLE}_access ON public.{_TABLE}"))
    op.drop_index(_INDEX, table_name=_TABLE)
    op.drop_constraint(_FOREIGN_KEY, _TABLE, type_="foreignkey")
    op.drop_column(_TABLE, _COLUMN)
    secure_registered_table(op.get_bind(), _TABLE)
