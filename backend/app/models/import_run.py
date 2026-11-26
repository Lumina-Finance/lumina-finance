"""Staged transaction import models"""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import VARCHAR, CheckConstraint, DateTime, ForeignKey, Index, Integer, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, check_values
from app.models.user import ImportRulesMode


class ImportRunSource(enum.StrEnum):
    """The importer a run came from

    Firefly III and Actual Budget runs both stage journal rows and share one commit. An OFX or QIF
    run stages and commits the same rows as a CSV one, and differs only in what the last import names
    """

    GENERIC = "generic"
    FIREFLY = "firefly"
    ACTUAL_BUDGET = "actual_budget"
    OFX = "ofx"
    QIF = "qif"


SOURCE_CHECK_VALUES = ", ".join(f"'{source}'" for source in ImportRunSource)


class ImportRun(Base):
    """One attempt to import a file, from the first staged batch to the commit

    A file too large for one request is staged over several, and none of it reaches the ledger
    until the commit writes the whole run in a single transaction. The run holds what every batch
    shares: who it belongs to, how many rows the file will write, and the account, category and
    merchant mappings each batch merges into
    """

    __tablename__ = "import_runs"
    __table_args__ = (
        CheckConstraint(f"source IN ({SOURCE_CHECK_VALUES})", name="ck_import_runs_source"),
        CheckConstraint(
            f"rules_mode IS NULL OR rules_mode IN ({check_values(ImportRulesMode)})",
            name="ck_import_runs_rules_mode",
        ),
        # One index for each way the scheduled cleanup finds a run to remove, an abandoned upload by
        # when it was started and a committed run by when it was committed
        Index("ix_import_runs_uncommitted_created_at", "created_at", postgresql_where=text("committed_at IS NULL")),
        Index("ix_import_runs_committed_at", "committed_at", postgresql_where=text("committed_at IS NOT NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)

    # Which importer opened the run, which decides what its staged rows hold and which commit
    # writes them. Defaulted in the database as well, so a run staged before this column existed
    # reads as the generic CSV import it was
    source: Mapped[str] = mapped_column(
        VARCHAR(32),
        nullable=False,
        default=ImportRunSource.GENERIC,
        server_default=ImportRunSource.GENERIC.value,
    )

    # The choice of when import rules apply that the user had when the run was opened. The save goes
    # by it even if the choice changes while the file is staged. Empty on a run from another importer and
    # on a run from before the choice, and those save as they always did
    rules_mode: Mapped[str | None] = mapped_column(VARCHAR(16))

    # What the file will write, checked against the staged rows before a commit runs, so a run
    # missing a batch is refused rather than importing part of a file. For a Firefly III or Actual
    # Budget run this counts journal rows, which a transfer between two imported accounts writes twice
    expected_transaction_count: Mapped[int] = mapped_column(Integer, nullable=False)

    # Each batch carries the mappings its own rows reference, merged in here by source, so the
    # commit resolves every row against one set of answers
    account_mappings: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    category_mappings: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)

    # Only the merchant names the user answered by hand, so a run whose merchants were all left to
    # match or be created by name holds none. Defaulted in the database as well, so a run staged
    # before this column existed reads as one that answered nothing
    merchant_mappings: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    # Only the tag names the user answered by hand, held the way the merchant answers are
    tag_mappings: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    # What a provider import writes after its transactions: budgets whose tracked categories are
    # named by category mapping source, since a category the import creates has no id until the
    # commit, and the account mapping sources to archive once everything else is written
    budget_drafts: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default="[]",
    )
    archive_account_sources: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default="[]",
    )

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())

    # Set once the run has been written to the ledger, with the summary it returned. A commit whose
    # response was lost is answered from these rather than importing the file a second time
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    summary: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # The name of the file the user picked, shown with the last import
    file_name: Mapped[str | None] = mapped_column(VARCHAR(255))

    # How a CSV file was read, which the commit saves for the account its rows went to. Absent for a
    # file read without a header row and for every import from another app
    csv_layout: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # The saved layout the commit replaced, which undoing the import puts back. Absent when the commit
    # created the layout or saved none
    replaced_csv_layout: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    # What the commit replaced in each account's remembered source, by account id: the source, or null
    # for an account that had none. Undoing the import puts these back. Absent when the commit saved
    # no account's source
    replaced_account_sources: Mapped[dict[str, str | None] | None] = mapped_column(JSONB)

    # When the last request to save the run was made. The save runs after that request is answered, so
    # a run holding this without a committed_at is being saved, was stopped before it finished, or was
    # refused, and save_error then says why. A later request overwrites it, so it tells one attempt from the next
    save_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # The status and detail the last attempt to save the run was refused with. A poll for the
    # outcome answers with them. Cleared by the next request to save
    save_error: Mapped[dict[str, Any] | None] = mapped_column(JSONB)


class ImportStagedRow(Base):
    """One row of a staged file, parked until its run is committed

    Nothing outside the commit reads these, so a run abandoned before it commits leaves rows that
    are invisible rather than transactions in the ledger
    """

    __tablename__ = "import_staged_rows"
    __table_args__ = (
        # Re-sending a batch whose response was lost stages the same positions again, so the
        # unique constraint is what makes that resend harmless instead of duplicating the rows
        UniqueConstraint("import_run_id", "row_index", name="uq_import_staged_row_run_index"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    import_run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("import_runs.id", ondelete="CASCADE"), nullable=False)

    # Repeated from the run so the row-level security policy compares a column on this table
    # rather than reading the run, which every staged row would otherwise have to do
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)

    # Position in the file, which orders the commit and keeps a batch sent twice from staging its
    # rows twice
    row_index: Mapped[int] = mapped_column(Integer, nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
