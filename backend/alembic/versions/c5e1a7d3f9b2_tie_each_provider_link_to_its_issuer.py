"""tie each provider link to its issuer

Revision ID: c5e1a7d3f9b2
Revises: 672ef138e42f
Create Date: 2026-11-30 19:50:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c5e1a7d3f9b2"
down_revision: str | Sequence[str] | None = "672ef138e42f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Record on each linked identity the issuer it signs in under, and make it part of what a link is unique on

    Every existing link is given its provider's issuer as stored now. Nothing records the issuer a link was made
    under, so on an install that changed a provider's issuer before this revision, links made under the old
    issuer are given the new one and keep matching as they did before
    """
    op.add_column("oidc_identities", sa.Column("issuer", sa.Text(), nullable=True))
    op.execute("UPDATE oidc_identities SET issuer = oidc_providers.issuer FROM oidc_providers WHERE oidc_providers.id = oidc_identities.provider_id")
    op.alter_column("oidc_identities", "issuer", existing_type=sa.Text(), nullable=False)
    op.drop_constraint("uq_oidc_identity_provider_subject", "oidc_identities", type_="unique")
    op.create_unique_constraint("uq_oidc_identity_provider_issuer_subject", "oidc_identities", ["provider_id", "issuer", "subject"])


def downgrade() -> None:
    """Drop the issuer, first deleting every link made under an issuer its provider no longer has

    Without the issuer, a link made under an old issuer would match under the provider's current issuer, so
    those links are deleted rather than kept. Their owners link again from Settings. Links under their
    provider's current issuer are kept
    """
    op.execute(
        "DELETE FROM oidc_identities USING oidc_providers "
        "WHERE oidc_providers.id = oidc_identities.provider_id AND oidc_identities.issuer <> oidc_providers.issuer"
    )
    op.drop_constraint("uq_oidc_identity_provider_issuer_subject", "oidc_identities", type_="unique")
    op.create_unique_constraint("uq_oidc_identity_provider_subject", "oidc_identities", ["provider_id", "subject"])
    op.drop_column("oidc_identities", "issuer")
