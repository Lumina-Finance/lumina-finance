"""split transactions into parts

Revision ID: c3d8f1a6e297
Revises: b5e2d8a4c1f7
Create Date: 2026-12-06 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls.functions import create_helper_functions

revision: str = "c3d8f1a6e297"
down_revision: str | Sequence[str] | None = "b5e2d8a4c1f7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Let a transaction hold parts that count in its place, and count the parts in budget spend

    Every transaction that exists now is unsplit and has no parts, so every total stays as it was
    """
    op.add_column(
        "transactions",
        sa.Column("split_parent_id", sa.Uuid(), sa.ForeignKey("transactions.id", ondelete="CASCADE"), nullable=True),
    )
    op.add_column("transactions", sa.Column("split_position", sa.SmallInteger(), nullable=True))
    op.add_column("transactions", sa.Column("is_split", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.create_check_constraint(
        "ck_transactions_part_is_not_split",
        "transactions",
        "NOT (is_split AND split_parent_id IS NOT NULL)",
    )
    op.create_check_constraint(
        "ck_transactions_part_has_position",
        "transactions",
        "(split_parent_id IS NULL) = (split_position IS NULL)",
    )
    op.create_unique_constraint(
        "uq_transactions_split_position",
        "transactions",
        ["split_parent_id", "split_position"],
        deferrable=True,
        initially="DEFERRED",
    )
    create_helper_functions(op.get_bind())


def downgrade() -> None:
    """Drop the split columns and count every transaction in budget spend again

    Refused while any transaction has parts, since dropping them would count each split amount twice
    in every total and lose the parts' categories, merchants and tags. Please remove every split first
    """
    has_parts = op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM transactions WHERE split_parent_id IS NOT NULL)")).scalar()
    if has_parts:
        raise RuntimeError("Transactions still have parts. Please remove every split before downgrading")
    op.execute(sa.text(_BUDGET_SPEND_ROWS_BEFORE))
    op.drop_constraint("uq_transactions_split_position", "transactions", type_="unique")
    op.drop_constraint("ck_transactions_part_has_position", "transactions", type_="check")
    op.drop_constraint("ck_transactions_part_is_not_split", "transactions", type_="check")
    op.drop_column("transactions", "is_split")
    op.drop_column("transactions", "split_position")
    op.drop_column("transactions", "split_parent_id")


# The budget spend function as the previous revision left it, so a downgrade restores it exactly
_BUDGET_SPEND_ROWS_BEFORE = """
CREATE OR REPLACE FUNCTION public.budget_spend_rows(p_budget_ids uuid[], p_now timestamptz)
RETURNS TABLE (
    id uuid,
    category_id uuid,
    account_id uuid,
    date date,
    account_currency varchar,
    budget_currency varchar,
    amount_sum numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' SET jit = off AS $$
    SELECT b.id, t.category_id, t.account_id, t.dt, a.currency, bb.currency, sum(t.amount)
    FROM public.budgets b
    JOIN public.base_budgets bb ON b.base_budget_id = bb.id
    LEFT JOIN public.groups owner_group ON bb.group_id = owner_group.id
    JOIN public.users budget_owner ON budget_owner.id = COALESCE(bb.owner_id, owner_group.owner_id)
    JOIN public.budget_tracked_categories btc
        ON btc.base_budget_id = bb.id
        AND btc.added_at <= b.period_end
        AND (btc.removed_at IS NULL OR btc.removed_at > b.period_end)
    CROSS JOIN LATERAL (
        SELECT pa.id, pa.currency FROM public.accounts pa WHERE pa.owner_id = bb.owner_id
        UNION ALL
        SELECT ga.id, ga.currency FROM public.accounts ga WHERE ga.group_id = bb.group_id
    ) a
    CROSS JOIN LATERAL (
        SELECT spent.category_id, spent.account_id, spent.dt, spent.amount
        FROM public.transactions spent
        WHERE spent.account_id = a.id
            AND spent.category_id = btc.category_id
            AND spent.dt >= b.period_start
            AND spent.dt <= b.period_end
            AND spent.dt <= (p_now AT TIME ZONE budget_owner.tz)::date
        OFFSET 0
    ) t
    WHERE b.id = ANY(p_budget_ids)
        AND public.can_access_base_budget(bb.id)
    GROUP BY b.id, t.category_id, t.account_id, t.dt, a.currency, bb.currency
$$
"""
