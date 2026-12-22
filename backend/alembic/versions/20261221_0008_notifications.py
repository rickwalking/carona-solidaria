"""Notifications: devices, inbox, waiting notices, push deliveries, member preferences

Revision ID: 0008
Revises: 0007
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
ENUMS = {
    "device_platform": ("ios", "android"),
    "notice_category": ("transactional", "discovery", "announcement"),
    "delivery_status": (
        "sending",
        "sent",
        "delivered",
        "delivered_unconfirmed",
        "failed",
        "abandoned",
    ),
}
# In creation order. DELETE: members' purges, unregistered devices, and the 90-day retention.
TABLES = ("device_tokens", "notifications_inbox", "waiting_notices", "notification_deliveries")
PREFERENCES = ("notify_discovery", "notify_announcements")


def _enum(name: str) -> postgresql.ENUM:
    return postgresql.ENUM(*ENUMS[name], name=name, create_type=False)


def _id(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.Uuid(), nullable=nullable)


def _instant(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _member(table: str, column: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint([column], ["users.id"], name=op.f(f"fk_{table}_{column}_users"))


def _inbox(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["inbox_id"],
        ["notifications_inbox.id"],
        name=op.f(f"fk_{table}_inbox_id_notifications_inbox"),
        ondelete="SET NULL",
    )


def _create_devices_and_inbox() -> None:
    op.create_table(
        "device_tokens",
        _id("id"),
        _id("user_id"),
        sa.Column("expo_push_token", sa.String(200), nullable=False),
        sa.Column("platform", _enum("device_platform"), nullable=False),
        _instant("last_seen_at"),
        _member("device_tokens", "user_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_device_tokens")),
        sa.UniqueConstraint("expo_push_token", name=op.f("uq_device_tokens_expo_push_token")),
    )
    op.create_index(op.f("ix_device_tokens_user_id"), "device_tokens", ["user_id"])
    op.create_table(
        "notifications_inbox",
        _id("id"),
        _id("user_id"),
        _id("source_id"),
        sa.Column("kind", sa.String(40), nullable=False),
        _id("ref_id"),
        _instant("created_at"),
        _instant("read_at", nullable=True),
        _member("notifications_inbox", "user_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notifications_inbox")),
        sa.UniqueConstraint("source_id", "user_id", name=op.f("uq_notifications_inbox_source_id")),
    )
    op.create_index(
        op.f("ix_notifications_inbox_user_id"),
        "notifications_inbox",
        ["user_id", "created_at", "id"],
    )


def _create_waiting() -> None:
    op.create_table(
        "waiting_notices",
        _id("id"),
        _id("source_id"),
        _id("recipient_id"),
        sa.Column("kind", sa.String(40), nullable=False),
        _id("ref_id"),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        _id("ride_id", nullable=True),
        _id("counterpart_id", nullable=True),
        _id("inbox_id", nullable=True),
        _instant("created_at"),
        _instant("closed_at", nullable=True),
        _member("waiting_notices", "recipient_id"),
        _member("waiting_notices", "counterpart_id"),
        _inbox("waiting_notices"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_waiting_notices")),
        sa.UniqueConstraint(
            "recipient_id", "source_id", name=op.f("uq_waiting_notices_recipient_id")
        ),
    )
    op.create_index(
        "ix_waiting_notices_open",
        "waiting_notices",
        ["recipient_id"],
        postgresql_where=sa.text("closed_at IS NULL"),
    )
    op.create_index(op.f("ix_waiting_notices_inbox_id"), "waiting_notices", ["inbox_id"])


def _create_deliveries() -> None:
    op.create_table(
        "notification_deliveries",
        _id("id"),
        _id("recipient_id"),
        _id("device_id", nullable=True),
        _id("source_id"),
        sa.Column("category", _enum("notice_category"), nullable=False),
        sa.Column("kind", sa.String(40), nullable=False),
        _id("ref_id"),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        _id("counterpart_id", nullable=True),
        _id("inbox_id", nullable=True),
        sa.Column("matches", sa.Integer(), nullable=False),
        sa.Column("dedupe_key", sa.String(64), nullable=False),
        sa.Column("status", _enum("delivery_status"), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        _instant("created_at"),
        _instant("claimed_at"),
        _instant("sending_since"),
        _instant("sent_at", nullable=True),
        sa.Column("expo_ticket_id", sa.String(100), nullable=True),
        sa.Column("last_error", sa.String(64), nullable=True),
        sa.CheckConstraint(
            "status <> 'sent' OR expo_ticket_id IS NOT NULL",
            name=op.f("ck_notification_deliveries_ticket"),
        ),
        _member("notification_deliveries", "recipient_id"),
        _member("notification_deliveries", "counterpart_id"),
        sa.ForeignKeyConstraint(
            ["device_id"],
            ["device_tokens.id"],
            name=op.f("fk_notification_deliveries_device_id_device_tokens"),
            ondelete="SET NULL",
        ),
        _inbox("notification_deliveries"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notification_deliveries")),
        sa.UniqueConstraint("dedupe_key", name=op.f("uq_notification_deliveries_dedupe_key")),
    )
    op.create_index(
        op.f("ix_notification_deliveries_recipient_id"),
        "notification_deliveries",
        ["recipient_id", "ref_id"],
    )
    op.create_index(
        op.f("ix_notification_deliveries_device_id"), "notification_deliveries", ["device_id"]
    )
    op.create_index(
        op.f("ix_notification_deliveries_inbox_id"), "notification_deliveries", ["inbox_id"]
    )
    op.create_index(
        "ix_notification_deliveries_open",
        "notification_deliveries",
        ["status"],
        postgresql_where=sa.text("status IN ('sending', 'sent')"),
    )


def upgrade() -> None:
    for name in ENUMS:
        _enum(name).create(op.get_bind())
    for column in PREFERENCES:
        op.add_column(
            "users", sa.Column(column, sa.Boolean(), server_default=sa.true(), nullable=False)
        )
    _create_devices_and_inbox()
    _create_waiting()
    _create_deliveries()
    for table in TABLES:
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO carona_app")


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
    for column in reversed(PREFERENCES):
        op.drop_column("users", column)
    for name in reversed(ENUMS):
        _enum(name).drop(op.get_bind())
