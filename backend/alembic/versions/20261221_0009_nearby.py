"""Nearby search: daily quota and who was shown to whom; narrower commitment triggers

Revision ID: 0009
Revises: 0006
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0009"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

GRANTS = {
    "api_quotas": "SELECT, INSERT, UPDATE, DELETE",
    "nearby_exposure": "SELECT, INSERT, DELETE",
}

# Which columns a commitment depends on. An update of any other one, such as the expiry of an
# exact point, must not touch the commitments: it would repair a drift that has to be reported.
COMMITMENT_TRIGGERS = {
    "ride_offers": ("sync_offer_commitment", "status, direction, event_id, driver_id"),
    "bookings": ("sync_booking_commitment", "status, legs, event_id, passenger_id"),
}


def _sync_on(updates: dict[str, str]) -> None:
    for table, (function, _) in COMMITMENT_TRIGGERS.items():
        op.execute(f"DROP TRIGGER sync_commitment ON public.{table}")
        op.execute(
            f"CREATE TRIGGER sync_commitment AFTER INSERT OR {updates[table]} OR DELETE"
            f" ON public.{table} FOR EACH ROW EXECUTE FUNCTION public.{function}()"
        )


def upgrade() -> None:
    _sync_on({table: f"UPDATE OF {columns}" for table, (_, columns) in COMMITMENT_TRIGGERS.items()})
    op.create_table(
        "api_quotas",
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("nearby_calls", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "nearby_calls BETWEEN 0 AND 200", name=op.f("ck_api_quotas_nearby_calls")
        ),
        sa.ForeignKeyConstraint(
            ["member_id"], ["users.id"], name=op.f("fk_api_quotas_member_id_users")
        ),
        sa.PrimaryKeyConstraint("member_id", "day", name=op.f("pk_api_quotas")),
    )
    op.create_table(
        "nearby_exposure",
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("member_id <> target_id", name=op.f("ck_nearby_exposure_self")),
        sa.ForeignKeyConstraint(
            ["member_id"], ["users.id"], name=op.f("fk_nearby_exposure_member_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["event_id"],
            ["church_events.id"],
            name=op.f("fk_nearby_exposure_event_id_church_events"),
        ),
        sa.ForeignKeyConstraint(
            ["target_id"], ["users.id"], name=op.f("fk_nearby_exposure_target_id_users")
        ),
        sa.PrimaryKeyConstraint(
            "member_id", "event_id", "target_id", name=op.f("pk_nearby_exposure")
        ),
    )
    op.create_index(op.f("ix_nearby_exposure_event_id"), "nearby_exposure", ["event_id"])
    for table, privileges in GRANTS.items():
        op.execute(f"GRANT {privileges} ON {table} TO carona_app")


def downgrade() -> None:
    _sync_on(dict.fromkeys(COMMITMENT_TRIGGERS, "UPDATE"))
    for table in reversed(GRANTS):
        op.drop_table(table)
