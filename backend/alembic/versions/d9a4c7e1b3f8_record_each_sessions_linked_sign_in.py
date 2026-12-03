"""record each session's linked sign-in

Revision ID: d9a4c7e1b3f8
Revises: e4b8d2f6a1c3
Create Date: 2026-12-01 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d9a4c7e1b3f8"
down_revision: str | Sequence[str] | None = "e4b8d2f6a1c3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the linked sign-in each session signed in through, and whether its sign-in is recorded

    Every session that exists now is marked as not recorded, since nothing says how it signed in. The
    server ends such a session at its next start only when its account is left with no way to sign in
    but a provider that can't. Sessions made after this are recorded
    """
    op.add_column("auth_sessions", sa.Column("oidc_identity_id", sa.Uuid(), nullable=True))
    op.add_column("auth_sessions", sa.Column("is_sign_in_recorded", sa.Boolean(), nullable=False, server_default="false"))
    op.alter_column("auth_sessions", "is_sign_in_recorded", server_default="true")

    # Cleared rather than cascading, so removing a link never ends the session that removed it
    op.create_foreign_key(
        "fk_auth_sessions_oidc_identity_id_oidc_identities",
        "auth_sessions",
        "oidc_identities",
        ["oidc_identity_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_auth_sessions_oidc_identity_id"), "auth_sessions", ["oidc_identity_id"], unique=False)


def downgrade() -> None:
    """Drop the record of how each session signed in

    Nothing else reads it, so every session stays signed in. A later upgrade marks them all as not
    recorded again
    """
    op.drop_index(op.f("ix_auth_sessions_oidc_identity_id"), table_name="auth_sessions")
    op.drop_constraint("fk_auth_sessions_oidc_identity_id_oidc_identities", "auth_sessions", type_="foreignkey")
    op.drop_column("auth_sessions", "is_sign_in_recorded")
    op.drop_column("auth_sessions", "oidc_identity_id")
