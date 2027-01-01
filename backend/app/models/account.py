"""Account and tax-advantaged category models"""

import uuid
from datetime import date, datetime

from sqlalchemy import (
    VARCHAR,
    BigInteger,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    SmallInteger,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import AccountKind, AccountType, Base, PermissionLevel, TaxTreatment
from app.models.institution import Institution


class Account(Base):
    """Represent a real-world financial account, owned by one person who can share it with members of a group"""

    __tablename__ = "accounts"
    __table_args__ = (
        # Each permission names the account together with its owner, and a foreign key needs the pair unique
        UniqueConstraint("id", "owner_id", name="uq_accounts_id_owner"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)

    # Indexed so the read rule and the account helpers find a user's accounts without reading everyone's
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    account_kind: Mapped[AccountKind] = mapped_column(nullable=False)
    account_type: Mapped[AccountType] = mapped_column(nullable=False)
    tax_advantaged_category_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tax_advantaged_categories.id", ondelete="SET NULL"),
    )
    name: Mapped[str] = mapped_column(VARCHAR(256), nullable=False)
    institution_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("institutions.id"))
    institution: Mapped[Institution | None] = relationship(lazy="raise")
    currency: Mapped[str] = mapped_column(VARCHAR(3), ForeignKey("currencies.id"), nullable=False)
    credit_limit: Mapped[int | None] = mapped_column(BigInteger)  # Liability accounts only; null on assets and unset liabilities
    is_archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # Free text the owner keeps about the account
    notes: Mapped[str | None] = mapped_column(VARCHAR(2000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class AccountPermission(Base):
    """Represent the access an account's owner gives a member of a group they both belong to

    A person can hold one through each of several groups, and the highest level counts
    """

    __tablename__ = "account_permissions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["group_id", "user_id"],
            ["group_members.group_id", "group_members.user_id"],
            ondelete="CASCADE",
        ),
        # Ends the access when the owner leaves the group, as the key above does when the member leaves
        ForeignKeyConstraint(
            ["group_id", "owner_id"],
            ["group_members.group_id", "group_members.user_id"],
            name="fk_account_permissions_owner_member",
            ondelete="CASCADE",
        ),
        # Keeps the owner named here the account's own
        ForeignKeyConstraint(
            ["account_id", "owner_id"],
            ["accounts.id", "accounts.owner_id"],
            name="fk_account_permissions_record_owner",
            ondelete="CASCADE",
        ),
        UniqueConstraint("group_id", "user_id", "account_id", name="uq_account_perm_member_account"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False)
    # Indexed so the account helpers find a user's grants without reading everyone's
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    # Indexed so an account change finds the groups it is shared through without reading everyone's
    account_id: Mapped[uuid.UUID] = mapped_column(nullable=False, index=True)

    # Indexed so removing a member finds the access they gave without reading everyone's
    owner_id: Mapped[uuid.UUID] = mapped_column(nullable=False, index=True)
    level: Mapped[PermissionLevel] = mapped_column(nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class AccountBalanceSnapshot(Base):
    """End-of-day balance record for historical balance charts and net worth tracking

    Snapshots include a zero-balance anchor plus one row per (account, day) where
    a transaction occurred. The backend maintains these automatically on
    transaction mutations — never written to directly by users
    """

    __tablename__ = "account_balance_snapshots"

    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    balance: Mapped[int] = mapped_column(BigInteger, nullable=False)  # In currency base units
    dt: Mapped[date] = mapped_column(Date, primary_key=True, nullable=False)


class TaxAdvantagedCategory(Base):
    """Represent an individual-owned tax-advantaged category"""

    __tablename__ = "tax_advantaged_categories"
    __table_args__ = (
        # The read rule looks up the categories of the user's groups here, and few categories have a group
        Index("ix_tax_advantaged_categories_group_id", "group_id", postgresql_where=text("group_id IS NOT NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)

    # Indexed so the read rule finds a user's categories without reading everyone's
    category_owner_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    group_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(VARCHAR(256), nullable=False)
    tax_treatment: Mapped[TaxTreatment] = mapped_column(nullable=False)
    currency: Mapped[str] = mapped_column(VARCHAR(3), ForeignKey("currencies.id"), nullable=False)
    lifetime_contribution_limit: Mapped[int | None] = mapped_column(BigInteger)
    accrued_contributions: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )

    # Whether a transfer with both sides on accounts linked to this category counts toward its
    # contribution and withdrawal limits. False leaves it out of both totals
    counts_internal_transfers: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class TaxAdvantagedCategoryLimit(Base):
    """Represent per-category, per-year contribution and withdrawal limits"""

    __tablename__ = "tax_advantaged_category_limits"

    tax_advantaged_category_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("tax_advantaged_categories.id", ondelete="CASCADE"), primary_key=True, nullable=False
    )
    year: Mapped[int] = mapped_column(SmallInteger, primary_key=True, nullable=False)
    contribution_limit: Mapped[int] = mapped_column(BigInteger, nullable=False)  # Annual limit in currency base units
    withdrawal_limit: Mapped[int | None] = mapped_column(BigInteger)  # Null = no limit
    accrued_contributions: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )
    accrued_withdrawals: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )
