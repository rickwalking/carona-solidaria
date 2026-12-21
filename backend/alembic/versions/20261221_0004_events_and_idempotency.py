"""Church events and idempotency keys

Revision ID: 0004
Revises: 0003
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.shared.geo import GeoPointType

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "church_events",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("description", sa.String(), nullable=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("venue_name", sa.String(), nullable=False),
        sa.Column("venue_point", GeoPointType(), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("is_test", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.CheckConstraint("ends_at > starts_at", name=op.f("ck_church_events_schedule")),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_church_events_created_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_church_events")),
        # Target of the test-cohort composite foreign keys (CS-008).
        sa.UniqueConstraint("id", "is_test", name=op.f("uq_church_events_id")),
    )
    op.create_index(
        op.f("ix_church_events_venue_point"),
        "church_events",
        ["venue_point"],
        postgresql_using="gist",
    )
    # No DELETE: events are cancelled, never removed.
    op.execute("GRANT SELECT, INSERT, UPDATE ON church_events TO carona_app")

    op.create_table(
        "idempotency_keys",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("request_hash", sa.LargeBinary(), nullable=False),
        sa.Column("response_status", sa.SmallInteger(), nullable=False),
        sa.Column("response_body", postgresql.JSONB(none_as_null=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_idempotency_keys_user_id_users")
        ),
        sa.PrimaryKeyConstraint("user_id", "key", name=op.f("pk_idempotency_keys")),
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO carona_app")


def downgrade() -> None:
    op.drop_table("idempotency_keys")
    op.drop_table("church_events")
