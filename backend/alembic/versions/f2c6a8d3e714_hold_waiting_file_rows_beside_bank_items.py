"""hold waiting file rows beside bank items

Revision ID: f2c6a8d3e714
Revises: e4b9d1a7c352
Create Date: 2026-11-26 09:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import secure_registered_table

revision: str = "f2c6a8d3e714"
down_revision: str | Sequence[str] | None = "e4b9d1a7c352"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_IDENTITY_CHECK = (
    "(source = 'bank' AND provider IS NOT NULL AND external_account_id IS NOT NULL AND external_transaction_hash IS NOT NULL) "
    "OR (source = 'file' AND provider IS NULL AND external_account_id IS NULL AND external_transaction_hash IS NULL)"
)
_FILE_ROW_CHECK = (
    "(source = 'file' AND disposition = 'awaiting_review' AND file_values IS NOT NULL) "
    "OR (source = 'bank' AND file_values IS NULL AND import_run_id IS NULL AND bank_transaction_hash IS NULL)"
)


def upgrade() -> None:
    """Let a bank transaction be a row of an imported file waiting for review, and secure the run it names

    Every existing row is a bank item, so none changes. The bank identity columns may now be empty, but
    only on a file row, which a check holds to. The write rule of the table's policy also has to see the
    import run a row names, so the policy is replaced with it
    """
    op.add_column("bank_transactions", sa.Column("source", sa.VARCHAR(length=8), server_default="bank", nullable=False))
    op.add_column("bank_transactions", sa.Column("import_run_id", sa.Uuid(), nullable=True))
    op.add_column("bank_transactions", sa.Column("bank_transaction_hash", sa.VARCHAR(length=64), nullable=True))
    op.add_column("bank_transactions", sa.Column("file_values", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.create_foreign_key(
        "bank_transactions_import_run_id_fkey", "bank_transactions", "import_runs", ["import_run_id"], ["id"], ondelete="SET NULL"
    )
    for column in ("provider", "external_account_id", "external_transaction_hash"):
        op.alter_column("bank_transactions", column, nullable=True)

    op.create_check_constraint("ck_bank_transactions_source", "bank_transactions", "source IN ('bank', 'file')")
    op.create_check_constraint("ck_bank_transactions_identity", "bank_transactions", _IDENTITY_CHECK)
    op.create_check_constraint("ck_bank_transactions_file_row", "bank_transactions", _FILE_ROW_CHECK)
    op.create_index(
        "uq_bank_transactions_file_hash",
        "bank_transactions",
        ["account_id", "bank_transaction_hash"],
        unique=True,
        postgresql_where=sa.text("source = 'file' AND bank_transaction_hash IS NOT NULL"),
    )
    op.create_index(
        "ix_bank_transactions_import_run_id",
        "bank_transactions",
        ["import_run_id"],
        postgresql_where=sa.text("import_run_id IS NOT NULL"),
    )

    op.execute(sa.text("DROP POLICY bank_transactions_access ON public.bank_transactions"))
    secure_registered_table(op.get_bind(), "bank_transactions")


def downgrade() -> None:
    """Delete the rows of imported files still waiting for review, then take away what held them

    A waiting file row has no bank identity, so it can't stay once the identity columns are required
    again, and none of them is in the ledger yet. Every bank item and every decision on one is kept,
    so the rows from files the user was yet to review are the only data lost
    """
    op.execute(sa.text("DELETE FROM bank_transactions WHERE source = 'file'"))
    op.execute(sa.text("DROP POLICY bank_transactions_access ON public.bank_transactions"))
    op.drop_index("ix_bank_transactions_import_run_id", table_name="bank_transactions")
    op.drop_index("uq_bank_transactions_file_hash", table_name="bank_transactions")
    op.drop_constraint("ck_bank_transactions_file_row", "bank_transactions", type_="check")
    op.drop_constraint("ck_bank_transactions_identity", "bank_transactions", type_="check")
    op.drop_constraint("ck_bank_transactions_source", "bank_transactions", type_="check")
    for column in ("provider", "external_account_id", "external_transaction_hash"):
        op.alter_column("bank_transactions", column, nullable=False)
    op.drop_constraint("bank_transactions_import_run_id_fkey", "bank_transactions", type_="foreignkey")
    op.drop_column("bank_transactions", "file_values")
    op.drop_column("bank_transactions", "bank_transaction_hash")
    op.drop_column("bank_transactions", "import_run_id")
    op.drop_column("bank_transactions", "source")
    secure_registered_table(op.get_bind(), "bank_transactions")
