"""Transaction model"""

import uuid
from datetime import date, datetime

from sqlalchemy import (
    VARCHAR,
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    SmallInteger,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TransferCounterpartyScope

# Characters of a bank transaction hash in lower-case hex. The import page sends the bank account a
# statement names and the bank's ID for the transaction, and the server keeps HMAC-SHA256 of their
# SHA-256 digest under its secret key (app.bank_transaction_key), never the pair itself. Migration
# 7c2e9a4d1f58 builds the same hash in SQL for rows saved before, so a change to how it is built
# needs a migration that rebuilds every saved hash
BANK_TRANSACTION_HASH_LENGTH = 64


class Transaction(Base):
    """Core ledger: positive amount = inflow, negative = outflow. Transfers are two independent rows."""

    __tablename__ = "transactions"
    __table_args__ = (
        # Null-safe on both sides, so an account recorded without a scope is rejected rather
        # than passing on an unknown comparison
        CheckConstraint(
            "(counterparty_account_id IS NOT NULL) = (counterparty_account_scope IS NOT DISTINCT FROM 'TRACKED')",
            name="ck_transactions_counterparty_account_scope_matches_id",
        ),
        # Serves the merchant listing, which sums a per-transaction weight over a bounded date
        # range for each merchant. Leading on merchant_id means it also covers every lookup that
        # filters on the merchant alone, so no separate index on that column is needed
        Index("ix_transactions_merchant_id_dt", "merchant_id", "dt"),
        # Supports account and date lookups for history, analytics and snapshot rebuilds
        Index("ix_transactions_account_id_dt", "account_id", "dt"),
        # Holds each bank transaction once in an account, so two imports of overlapping statements
        # saving into it at once cannot both write it. The import leaves out what an account already
        # holds before writing, so only such a race reaches this
        Index(
            "uq_transactions_account_bank_transaction",
            "account_id",
            "bank_transaction_hash",
            unique=True,
            postgresql_where=text("bank_transaction_hash IS NOT NULL"),
        ),
        # A part is never split itself, so a split goes one level deep
        CheckConstraint(
            "NOT (is_split AND split_parent_id IS NOT NULL)",
            name="ck_transactions_part_is_not_split",
        ),
        # Every part has a place among its split transaction's parts, and only a part has one
        CheckConstraint(
            "(split_parent_id IS NULL) = (split_position IS NULL)",
            name="ck_transactions_part_has_position",
        ),
        # One part in each place. Checked at the commit, since reordering parts swaps places row by row.
        # Leading on the split transaction, it also finds a split transaction's parts
        UniqueConstraint(
            "split_parent_id",
            "split_position",
            name="uq_transactions_split_position",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Audit trail. Indexed so deleting a profile finds the transactions it created without reading everyone's
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    dt: Mapped[date] = mapped_column(Date, nullable=False)
    # The create and edit routes require one, so this is null only on a transaction recorded before
    # that rule or brought in by an import whose file named no merchant
    merchant_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("merchants.id"))

    # Indexed so deleting a category checks for the transactions in it without reading every user's
    category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("categories.id"), nullable=False, index=True)
    amount: Mapped[int] = mapped_column(BigInteger, nullable=False)  # In currency base units
    currency: Mapped[str] = mapped_column(VARCHAR(3), ForeignKey("currencies.id"), nullable=False)
    fx_rate: Mapped[float | None] = mapped_column(Numeric)  # Exchange rate to account currency
    notes: Mapped[str | None] = mapped_column(Text)

    # The counterparty account of a transfer. Recording it creates no transaction there and
    # moves no balance, so deleting that account has to be refused rather than cascade here.
    #
    # Deferred to the commit rather than checked per row, because deleting a user cascades into
    # their accounts and the transactions of each in one statement, and an immediate check fires or not
    # depending on which physical row the cascade reaches first. RESTRICT cannot be deferred at
    # all, so the refusal comes from NO ACTION at the end of the transaction, by which point a
    # cascade that removed both sides together leaves nothing to complain about
    counterparty_account_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("accounts.id", ondelete="NO ACTION", deferrable=True, initially="DEFERRED"),
        index=True,
    )
    counterparty_account_scope: Mapped[TransferCounterpartyScope | None] = mapped_column()

    # The import run that wrote this transaction, which is what undoing the import deletes by. Empty
    # on a transaction entered by hand or imported before runs recorded their transactions
    import_run_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("import_runs.id", ondelete="SET NULL"),
        index=True,
    )

    # A keyed one-way hash of the bank account an OFX statement names and the bank's own ID for the
    # transaction, so a later import into this account leaves the transaction out without the
    # server holding the account number. Empty on a transaction entered by hand, imported from a
    # file with no such ID, or saved before IDs were kept. No edit changes it, so an edited or moved
    # transaction is still recognised
    bank_transaction_hash: Mapped[str | None] = mapped_column(VARCHAR(BANK_TRANSACTION_HASH_LENGTH))

    # The split transaction this row is a part of. A part shares its split transaction's account, date
    # and currency, and the parts add up exactly to its amount, so a balance reads either the split
    # transaction or its parts and lands on the same figure
    split_parent_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("transactions.id", ondelete="CASCADE"))

    # A part's place among its split transaction's parts, from 0, in the order the user entered them.
    # The split transaction mirrors the first part's category, merchant and tags, so removing the split
    # leaves those and no hidden value keeps a category, merchant or tag from being deleted
    split_position: Mapped[int | None] = mapped_column(SmallInteger)

    # True while the transaction has parts. Every total by category, merchant, tag or kind reads the
    # parts in its place through COUNTED_TRANSACTION, so a split transaction counts nowhere. Written
    # only by the split service, in the same unit of work as the parts
    is_split: Mapped[bool] = mapped_column(nullable=False, default=False, server_default=text("false"))

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


# The rows that count in a total by category, merchant, tag or kind: every transaction except one that
# has parts, whose parts count in its place
COUNTED_TRANSACTION = Transaction.is_split.is_(False)

# The rows that move a balance once each: every transaction except a part, whose split transaction
# already carries the same amount on the same day and account
BALANCE_TRANSACTION = Transaction.split_parent_id.is_(None)
