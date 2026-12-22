"""Membership: users, identities, consents and refresh tokens

Revision ID: 0002
Revises: 0001
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
ENUMS = {
    "member_role": ("member", "coordinator", "admin"),
    "member_status": ("pending", "approved", "rejected", "suspended", "purged"),
    "suspension_reason": ("coordinator", "consent_withdrawn"),
    "identity_provider": ("google", "apple"),
    "consent_kind": ("terms", "privacy", "location", "church_membership", "analytics"),
}
TABLES = ("users", "identities", "consents", "refresh_tokens")


def _enum(name: str) -> postgresql.ENUM:
    return postgresql.ENUM(*ENUMS[name], name=name, create_type=False)


def _instant(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    # A trusted extension: the database owner may create it, no superuser needed.
    op.execute("CREATE EXTENSION IF NOT EXISTS citext")
    for name in ENUMS:
        _enum(name).create(op.get_bind())

    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(), nullable=True),
        sa.Column("phone", sa.String(), nullable=True),
        sa.Column("birth_date", sa.Date(), nullable=True),
        sa.Column("email", postgresql.CITEXT(), nullable=True),
        sa.Column("role", _enum("member_role"), nullable=False),
        sa.Column("status", _enum("member_status"), nullable=False),
        sa.Column("suspension_reason", _enum("suspension_reason"), nullable=True),
        sa.Column("is_test", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("approved_by", sa.Uuid(), nullable=True),
        _instant("approved_at", nullable=True),
        _instant("created_at"),
        _instant("updated_at"),
        sa.CheckConstraint(
            "num_nonnulls(name, phone, birth_date) IN (0, 3)", name=op.f("ck_users_onboarding")
        ),
        sa.CheckConstraint(
            "(status = 'suspended') = (suspension_reason IS NOT NULL)",
            name=op.f("ck_users_suspension"),
        ),
        sa.ForeignKeyConstraint(
            ["approved_by"], ["users.id"], name=op.f("fk_users_approved_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        # Target of the test-cohort composite foreign keys (CS-008).
        sa.UniqueConstraint("id", "is_test", name=op.f("uq_users_id")),
    )

    op.create_table(
        "identities",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("provider", _enum("identity_provider"), nullable=False),
        sa.Column("subject", sa.String(), nullable=False),
        sa.Column("email_at_provider", sa.String(), nullable=True),
        sa.Column("apple_refresh_token_enc", sa.String(), nullable=True),
        _instant("created_at"),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_identities_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_identities")),
        sa.UniqueConstraint("provider", "subject", name=op.f("uq_identities_provider")),
    )
    op.create_index(op.f("ix_identities_user_id"), "identities", ["user_id"])

    op.create_table(
        "consents",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("kind", _enum("consent_kind"), nullable=False),
        sa.Column("version", sa.String(), nullable=False),
        _instant("accepted_at"),
        _instant("revoked_at", nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_consents_user_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_consents")),
    )
    op.create_index(op.f("ix_consents_user_id"), "consents", ["user_id"])
    op.create_index(
        "uq_consents_active",
        "consents",
        ["user_id", "kind"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
    )

    op.create_table(
        "refresh_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("family_id", sa.Uuid(), nullable=False),
        _instant("expires_at"),
        _instant("revoked_at", nullable=True),
        _instant("created_at"),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_refresh_tokens_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_refresh_tokens")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_refresh_tokens_token_hash")),
    )
    op.create_index(op.f("ix_refresh_tokens_user_id"), "refresh_tokens", ["user_id"])
    op.create_index(
        "uq_refresh_tokens_live",
        "refresh_tokens",
        ["family_id"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
    )

    # No DELETE: members become tombstones. The purge (CS-011) grants what it needs.
    for table in TABLES:
        op.execute(f"GRANT SELECT, INSERT, UPDATE ON {table} TO carona_app")


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
    for name in reversed(ENUMS):
        _enum(name).drop(op.get_bind())
    op.execute("DROP EXTENSION citext")
