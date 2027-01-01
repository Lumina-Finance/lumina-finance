"""Give every account and budget an owner, and end access when its owner or member leaves the group.

Revision ID: a3e8c5d17f42
Revises: 8d1b6e3f9a24
Create Date: 2027-01-01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.db.rls import apply_rls, revoke_rls

revision: str = "a3e8c5d17f42"
down_revision: str | Sequence[str] | None = "8d1b6e3f9a24"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OWNER_OR_GROUP = "(owner_id IS NOT NULL AND group_id IS NULL) OR (owner_id IS NULL AND group_id IS NOT NULL)"

# (table of what is shared, table of the access given to it, that table's column naming what is shared)
_SHARED = (
    ("accounts", "account_permissions", "account_id"),
    ("base_budgets", "budget_permissions", "base_budget_id"),
)

# A group's owner belongs to it, as the app has always made them. One added straight to the database may not
_ADD_MISSING_OWNERS = """
    INSERT INTO group_members (group_id, user_id, is_admin)
    SELECT id, owner_id, true FROM groups
    ON CONFLICT (group_id, user_id) DO UPDATE SET is_admin = true WHERE NOT group_members.is_admin
"""

# A budget counts all of its owner's accounts from here on, and a group's counted only the group's. Access
# given to a group's budget ends, so nobody is shown the new owner's other spending without being given it
_END_ACCESS_TO_GROUP_BUDGETS = """
    DELETE FROM budget_permissions given USING base_budgets budget
    WHERE budget.id = given.base_budget_id AND budget.group_id IS NOT NULL
"""


def _end_access_the_app_never_honoured(table: str, grants: str, record_id: str) -> str:
    """Return the statement ending access given through a group that didn't own the record, or to its new owner"""
    # Built only from this module's own table and column names, never user input
    return f"""
        DELETE FROM {grants} given USING {table} record
        WHERE record.id = given.{record_id} AND (
            record.group_id IS DISTINCT FROM given.group_id
            OR given.user_id = (SELECT owner_id FROM groups WHERE id = record.group_id)
        )
    """  # noqa: S608


def _find_record_key(grants: str, table: str) -> str:
    """Return the name Postgres gave the key from a table of access to the record it is given on"""
    return next(key["name"] for key in sa.inspect(op.get_bind()).get_foreign_keys(grants) if key["referred_table"] == table)


def upgrade() -> None:
    """Make each account and budget a group owns its owner's, and tie the access given to both people's membership.

    The group's owner becomes the owner. No transaction, balance, period or tracked category changes. An
    account keeps the access given to it. A budget's ends, since a budget counts all of its owner's accounts.
    The group's other admins lose the access that came with being one. Access the app never honoured,
    given through another group or on a record a person owned, is deleted
    """
    # The access rules name the columns this changes, so they are rebuilt around it
    revoke_rls(op.get_bind())

    op.execute(sa.text(_ADD_MISSING_OWNERS))
    op.execute(sa.text(_END_ACCESS_TO_GROUP_BUDGETS))
    for table, grants, record_id in _SHARED:
        op.execute(sa.text(_end_access_the_app_never_honoured(table, grants, record_id)))

        op.drop_constraint(f"ck_{table}_owner_xor_group", table, type_="check")
        op.execute(
            sa.text(f"UPDATE {table} record SET owner_id = groups.owner_id FROM groups WHERE groups.id = record.group_id")  # noqa: S608
        )
        op.alter_column(table, "owner_id", existing_type=sa.Uuid(), nullable=False)
        op.drop_index(f"ix_{table}_group_id", table_name=table)
        op.drop_column(table, "group_id")
        op.create_unique_constraint(f"uq_{table}_id_owner", table, ["id", "owner_id"])

        op.add_column(grants, sa.Column("owner_id", sa.Uuid(), nullable=True))
        op.execute(
            sa.text(f"UPDATE {grants} given SET owner_id = record.owner_id FROM {table} record WHERE record.id = given.{record_id}")  # noqa: S608
        )
        op.alter_column(grants, "owner_id", existing_type=sa.Uuid(), nullable=False)
        op.drop_constraint(_find_record_key(grants, table), grants, type_="foreignkey")
        op.create_foreign_key(f"fk_{grants}_record_owner", grants, table, [record_id, "owner_id"], ["id", "owner_id"], ondelete="CASCADE")
        op.create_foreign_key(
            f"fk_{grants}_owner_member", grants, "group_members", ["group_id", "owner_id"], ["group_id", "user_id"], ondelete="CASCADE"
        )
        op.create_index(f"ix_{grants}_{record_id}", grants, [record_id])
        op.create_index(f"ix_{grants}_owner_id", grants, ["owner_id"])

    apply_rls(op.get_bind())


def downgrade() -> None:
    """Let a group own an account or budget again, without giving any back to one.

    No row changes. Every record stays with its owner, since nothing says which ones a group used to own.
    Access given stays in its table, and the version this returns to lists such a record without letting
    anyone but its owner open it. Upgrading again ends that access, since no record then has a group to
    compare with the one it was given through
    """
    revoke_rls(op.get_bind())

    for table, grants, record_id in reversed(_SHARED):
        op.drop_index(f"ix_{grants}_owner_id", table_name=grants)
        op.drop_index(f"ix_{grants}_{record_id}", table_name=grants)
        op.drop_constraint(f"fk_{grants}_owner_member", grants, type_="foreignkey")
        op.drop_constraint(f"fk_{grants}_record_owner", grants, type_="foreignkey")
        op.create_foreign_key(f"{grants}_{record_id}_fkey", grants, table, [record_id], ["id"], ondelete="CASCADE")
        op.drop_column(grants, "owner_id")

        op.drop_constraint(f"uq_{table}_id_owner", table, type_="unique")
        op.add_column(table, sa.Column("group_id", sa.Uuid(), nullable=True))
        op.create_foreign_key(f"{table}_group_id_fkey", table, "groups", ["group_id"], ["id"], ondelete="CASCADE")
        op.create_index(f"ix_{table}_group_id", table, ["group_id"], postgresql_where=sa.text("group_id IS NOT NULL"))
        op.alter_column(table, "owner_id", existing_type=sa.Uuid(), nullable=True)
        op.create_check_constraint(f"ck_{table}_owner_xor_group", table, _OWNER_OR_GROUP)

    apply_rls(op.get_bind())
