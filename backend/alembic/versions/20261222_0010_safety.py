"""Safety: blocks, reports, hidden notes, late cancellations and no-shows

Revision ID: 0010
Revises: 0009
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
ENUMS = {
    "report_reason": ("safety", "harassment", "no_show", "inappropriate", "other"),
    "report_status": ("open", "reviewed", "actioned"),
}
DETAILS_MAX_LENGTH = 1000
# Reports are deleted after a year (ADR 0009), and blocks when they are lifted or purged.
GRANTS = {
    "member_blocks": "INSERT, DELETE",
    "member_reports": "SELECT, INSERT, UPDATE, DELETE",
}


def _enum(name: str, *, create_type: bool = True) -> postgresql.ENUM:
    values = ENUMS.get(name, ())
    return postgresql.ENUM(*values, name=name, create_type=create_type)


def _hidden_notes(table: str) -> None:
    op.add_column(table, sa.Column("notes_hidden_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(table, sa.Column("hidden_by", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f(f"fk_{table}_hidden_by_users"), table, "users", ["hidden_by"], ["id"]
    )
    op.create_check_constraint(
        op.f(f"ck_{table}_hidden"), table, "num_nonnulls(notes_hidden_at, hidden_by) IN (0, 2)"
    )


def _create_reports() -> None:
    op.create_table(
        "member_reports",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("reporter_id", sa.Uuid(), nullable=False),
        sa.Column("reported_id", sa.Uuid(), nullable=False),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=True),
        sa.Column("reason", _enum("report_reason", create_type=False), nullable=False),
        sa.Column("details", sa.String(), nullable=True),
        sa.Column("status", _enum("report_status", create_type=False), nullable=False),
        sa.Column("reviewed_by", sa.Uuid(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("reporter_id <> reported_id", name=op.f("ck_member_reports_self")),
        sa.CheckConstraint(
            f"char_length(details) <= {DETAILS_MAX_LENGTH}", name=op.f("ck_member_reports_details")
        ),
        sa.CheckConstraint(
            "(status = 'open') = (reviewed_by IS NULL)"
            " AND (status = 'open') = (reviewed_at IS NULL)",
            name=op.f("ck_member_reports_review"),
        ),
        sa.ForeignKeyConstraint(
            ["reporter_id", "is_test"],
            ["users.id", "users.is_test"],
            name=op.f("fk_member_reports_reporter_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["reported_id", "is_test"],
            ["users.id", "users.is_test"],
            name=op.f("fk_member_reports_reported_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["booking_id"], ["bookings.id"], name=op.f("fk_member_reports_booking_id_bookings")
        ),
        sa.ForeignKeyConstraint(
            ["reviewed_by"], ["users.id"], name=op.f("fk_member_reports_reviewed_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_member_reports")),
    )
    op.create_index(
        op.f("ix_member_reports_reporter_id"), "member_reports", ["reporter_id", "created_at"]
    )
    op.create_index(op.f("ix_member_reports_reported_id"), "member_reports", ["reported_id"])
    op.create_index(op.f("ix_member_reports_created_at"), "member_reports", ["created_at"])


def upgrade() -> None:
    for name in ENUMS:
        _enum(name).create(op.get_bind())
    _create_reports()
    _hidden_notes("ride_offers")
    _hidden_notes("ride_requests")
    op.add_column(
        "bookings",
        sa.Column("late_cancellation", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.add_column(
        "bookings",
        sa.Column("no_show_by", _enum("booking_party", create_type=False), nullable=True),
    )
    op.add_column("bookings", sa.Column("no_show_at", sa.DateTime(timezone=True), nullable=True))
    for column in ("agreed_departure_at", "agreed_event_starts_at", "ended_by_block_at"):
        op.add_column("bookings", sa.Column(column, sa.DateTime(timezone=True), nullable=True))
    # What accepted bookings agreed to is what they have now.
    op.execute(
        "UPDATE bookings b SET agreed_departure_at = o.departure_at,"
        " agreed_event_starts_at = e.starts_at"
        " FROM ride_offers o, church_events e"
        " WHERE o.id = b.offer_id AND e.id = b.event_id AND b.status = 'accepted'"
    )
    op.add_column("users", sa.Column("recognized_as", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_users_recognized_as_users"), "users", "users", ["recognized_as"], ["id"]
    )
    for table, privileges in GRANTS.items():
        op.execute(f"GRANT {privileges} ON {table} TO carona_app")


def downgrade() -> None:
    op.execute("REVOKE INSERT, DELETE ON member_blocks FROM carona_app")
    op.drop_constraint(op.f("fk_users_recognized_as_users"), "users", type_="foreignkey")
    op.drop_column("users", "recognized_as")
    for column in (
        "ended_by_block_at",
        "agreed_event_starts_at",
        "agreed_departure_at",
        "no_show_at",
        "no_show_by",
        "late_cancellation",
    ):
        op.drop_column("bookings", column)
    for table in ("ride_requests", "ride_offers"):
        op.drop_constraint(op.f(f"ck_{table}_hidden"), table, type_="check")
        op.drop_constraint(op.f(f"fk_{table}_hidden_by_users"), table, type_="foreignkey")
        op.drop_column(table, "hidden_by")
        op.drop_column(table, "notes_hidden_at")
    op.drop_table("member_reports")
    for name in reversed(ENUMS):
        _enum(name).drop(op.get_bind())
