"""store what provider sign-ups need

Revision ID: 672ef138e42f
Revises: a8e3c5b1d476
Create Date: 2026-11-28 22:23:24.882112
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "672ef138e42f"
down_revision: str | Sequence[str] | None = "a8e3c5b1d476"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the empty columns a provider sign-up uses and let a provider row hold no stored secret

    Every provider row keeps the secret it has. Pending roundtrips and linked identities gain empty columns,
    so none of them carries a name, a confirmation or an organisation until a later sign-in sets one
    """
    op.add_column("oidc_authorization_requests", sa.Column("first_name", sa.VARCHAR(length=256), nullable=True))
    op.add_column("oidc_authorization_requests", sa.Column("last_name", sa.VARCHAR(length=256), nullable=True))
    op.add_column("oidc_authorization_requests", sa.Column("signup_token", sa.Text(), nullable=True))
    op.add_column("oidc_identities", sa.Column("organisation_id", sa.VARCHAR(length=255), nullable=True))
    op.alter_column("oidc_providers", "client_secret_encrypted", existing_type=sa.Text(), nullable=True)


def downgrade() -> None:
    """Drop the columns and require a stored secret again, refusing while a provider row has none

    Dropping the columns loses the organisation recorded on each linked identity, and the name and confirmation
    on any roundtrip still pending, which lasts minutes. A provider row with no stored secret has nothing to
    put back, and every linked identity hangs off it, so the downgrade stops and leaves the data as it is
    until those rows are removed

    Raises:
        RuntimeError: A provider row has no stored secret
    """
    unstored = op.get_bind().execute(sa.text("SELECT count(*) FROM oidc_providers WHERE client_secret_encrypted IS NULL")).scalar_one()
    if unstored:
        raise RuntimeError(f"{unstored} sign-in provider row(s) have no stored secret. Remove them before downgrading")

    op.alter_column("oidc_providers", "client_secret_encrypted", existing_type=sa.Text(), nullable=False)
    op.drop_column("oidc_identities", "organisation_id")
    op.drop_column("oidc_authorization_requests", "signup_token")
    op.drop_column("oidc_authorization_requests", "last_name")
    op.drop_column("oidc_authorization_requests", "first_name")
