"""Caronas: offers, requests, bookings, commitments, member locations and blocks

Revision ID: 0006
Revises: 0005
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.shared.geo import GeoPointType

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
ENUMS = {
    "ride_direction": ("to_event", "from_event", "round_trip"),
    "offer_status": ("open", "full", "cancelled", "completed"),
    "request_status": ("open", "matched", "cancelled"),
    "booking_status": (
        "pending",
        "accepted",
        "declined",
        "expired",
        "cancelled_by_driver",
        "cancelled_by_passenger",
        "completed",
    ),
    "booking_party": ("driver", "passenger"),
    "commitment_kind": ("driving", "riding"),
}
# In creation order.
TABLES = (
    "member_blocks",
    "member_locations",
    "ride_offers",
    "ride_requests",
    "bookings",
    "event_commitments",
)
# No DELETE: the history is anonymized, never removed (ADR 0011).
GRANTS = {
    "member_blocks": "SELECT",  # CS-010 adds the endpoints, and their grants.
    "member_locations": "SELECT, INSERT, UPDATE",
    "ride_offers": "SELECT, INSERT, UPDATE",
    "ride_requests": "SELECT, INSERT, UPDATE",
    "bookings": "SELECT, INSERT, UPDATE",
    "event_commitments": "SELECT",
}

DIRECTION_LEGS = """
CREATE FUNCTION public.ride_direction_legs(direction public.ride_direction)
RETURNS int4range LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE direction
    WHEN 'to_event'::public.ride_direction THEN pg_catalog.int4range(0, 1)
    WHEN 'from_event'::public.ride_direction THEN pg_catalog.int4range(1, 2)
    WHEN 'round_trip'::public.ride_direction THEN pg_catalog.int4range(0, 2)
END
"""

# SECURITY DEFINER: the application may not write `event_commitments` itself. `pg_temp` is
# named last, or Postgres would search it first.
SYNC_OFFER = """
CREATE FUNCTION public.sync_offer_commitment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.event_commitments WHERE offer_id = OLD.id;
    ELSIF NEW.status IN ('open', 'full') THEN
        INSERT INTO public.event_commitments AS c
            (id, event_id, member_id, legs, kind, offer_id)
        VALUES (pg_catalog.uuidv7(), NEW.event_id, NEW.driver_id,
                public.ride_direction_legs(NEW.direction), 'driving', NEW.id)
        ON CONFLICT (offer_id) DO UPDATE
            SET event_id = excluded.event_id, member_id = excluded.member_id,
                legs = excluded.legs
            WHERE (c.event_id, c.member_id, c.legs)
                IS DISTINCT FROM (excluded.event_id, excluded.member_id, excluded.legs);
    ELSE
        DELETE FROM public.event_commitments WHERE offer_id = NEW.id;
    END IF;
    RETURN NULL;
END $$
"""

SYNC_BOOKING = """
CREATE FUNCTION public.sync_booking_commitment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.event_commitments WHERE booking_id = OLD.id;
    ELSIF NEW.status = 'accepted' THEN
        INSERT INTO public.event_commitments AS c
            (id, event_id, member_id, legs, kind, booking_id)
        VALUES (pg_catalog.uuidv7(), NEW.event_id, NEW.passenger_id, NEW.legs, 'riding', NEW.id)
        ON CONFLICT (booking_id) DO UPDATE
            SET event_id = excluded.event_id, member_id = excluded.member_id,
                legs = excluded.legs
            WHERE (c.event_id, c.member_id, c.legs)
                IS DISTINCT FROM (excluded.event_id, excluded.member_id, excluded.legs);
    ELSE
        DELETE FROM public.event_commitments WHERE booking_id = NEW.id;
    END IF;
    RETURN NULL;
END $$
"""

# Not on every update: a finished booking may keep legs that its offer no longer has.
CHECK_LEGS = """
CREATE FUNCTION public.check_booking_legs() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF pg_catalog.isempty(NEW.legs) OR NOT EXISTS (
        SELECT FROM public.ride_offers o
        WHERE o.id = NEW.offer_id AND public.ride_direction_legs(o.direction) @> NEW.legs
    ) THEN
        RAISE EXCEPTION 'booking legs are not within the offer'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_bookings_legs';
    END IF;
    RETURN NEW;
END $$
"""

TRIGGERS = (
    """CREATE TRIGGER sync_commitment AFTER INSERT OR UPDATE OR DELETE ON public.ride_offers
    FOR EACH ROW EXECUTE FUNCTION public.sync_offer_commitment()""",
    """CREATE TRIGGER sync_commitment AFTER INSERT OR UPDATE OR DELETE ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.sync_booking_commitment()""",
    """CREATE TRIGGER check_legs BEFORE INSERT OR UPDATE OF legs, offer_id ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.check_booking_legs()""",
)
FUNCTIONS = (
    "check_booking_legs()",
    "sync_booking_commitment()",
    "sync_offer_commitment()",
    "ride_direction_legs(public.ride_direction)",
)


def _enum(name: str) -> postgresql.ENUM:
    return postgresql.ENUM(*ENUMS[name], name=name, create_type=False)


def _id(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.Uuid(), nullable=nullable)


def _instant(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _point(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, GeoPointType(), nullable=nullable)


def _party(table: str, column: str) -> tuple[sa.ForeignKeyConstraint, sa.ForeignKeyConstraint]:
    return (
        sa.ForeignKeyConstraint(
            ["event_id", "is_test"],
            ["church_events.id", "church_events.is_test"],
            name=op.f(f"fk_{table}_event_id_church_events"),
        ),
        sa.ForeignKeyConstraint(
            [column, "is_test"],
            ["users.id", "users.is_test"],
            name=op.f(f"fk_{table}_{column}_users"),
        ),
    )


def _create_member_tables() -> None:
    op.create_table(
        "member_blocks",
        _id("blocker_id"),
        _id("blocked_id"),
        _instant("created_at"),
        sa.CheckConstraint("blocker_id <> blocked_id", name=op.f("ck_member_blocks_self")),
        sa.ForeignKeyConstraint(
            ["blocker_id"], ["users.id"], name=op.f("fk_member_blocks_blocker_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["blocked_id"], ["users.id"], name=op.f("fk_member_blocks_blocked_id_users")
        ),
        sa.PrimaryKeyConstraint("blocker_id", "blocked_id", name=op.f("pk_member_blocks")),
    )
    op.create_index(op.f("ix_member_blocks_blocked_id"), "member_blocks", ["blocked_id"])

    op.create_table(
        "member_locations",
        _id("member_id"),
        _point("point", nullable=True),
        _point("area_point", nullable=True),
        sa.Column("changed_on", sa.Date(), nullable=False),
        sa.Column("changes", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "num_nonnulls(point, area_point) IN (0, 2)", name=op.f("ck_member_locations_area")
        ),
        sa.CheckConstraint("changes BETWEEN 0 AND 3", name=op.f("ck_member_locations_changes")),
        sa.ForeignKeyConstraint(
            ["member_id"], ["users.id"], name=op.f("fk_member_locations_member_id_users")
        ),
        sa.PrimaryKeyConstraint("member_id", name=op.f("pk_member_locations")),
    )


def _create_offers() -> None:
    op.create_table(
        "ride_offers",
        _id("id"),
        _id("event_id"),
        _id("driver_id"),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("direction", _enum("ride_direction"), nullable=False),
        _point("origin_point", nullable=True),
        _point("origin_area_point", nullable=True),
        sa.Column("seats_total", sa.Integer(), nullable=False),
        _instant("departure_at"),
        sa.Column("vehicle_description", sa.String(), nullable=False),
        sa.Column("notes", sa.String(), nullable=True),
        sa.Column("status", _enum("offer_status"), nullable=False),
        _instant("created_at"),
        _instant("cancelled_at", nullable=True),
        sa.CheckConstraint("seats_total BETWEEN 1 AND 8", name=op.f("ck_ride_offers_seats")),
        *_party("ride_offers", "driver_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ride_offers")),
        sa.UniqueConstraint("id", "event_id", name=op.f("uq_ride_offers_id")),
    )
    op.create_index(op.f("ix_ride_offers_event_id"), "ride_offers", ["event_id"])
    op.create_index(op.f("ix_ride_offers_driver_id"), "ride_offers", ["driver_id"])
    op.create_index(
        op.f("ix_ride_offers_origin_area_point"),
        "ride_offers",
        ["origin_area_point"],
        postgresql_using="gist",
    )


def _create_requests() -> None:
    op.create_table(
        "ride_requests",
        _id("id"),
        _id("event_id"),
        _id("passenger_id"),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("direction", _enum("ride_direction"), nullable=False),
        sa.Column("legs", postgresql.INT4RANGE(), nullable=False),
        _point("pickup_point", nullable=True),
        _point("pickup_area_point", nullable=True),
        sa.Column("seats_needed", sa.Integer(), nullable=False),
        sa.Column("accompanying_minors", sa.Integer(), nullable=False),
        sa.Column("notes", sa.String(), nullable=True),
        sa.Column("status", _enum("request_status"), nullable=False),
        _instant("created_at"),
        sa.CheckConstraint("seats_needed BETWEEN 1 AND 8", name=op.f("ck_ride_requests_seats")),
        sa.CheckConstraint(
            "accompanying_minors BETWEEN 0 AND seats_needed - 1",
            name=op.f("ck_ride_requests_minors"),
        ),
        sa.CheckConstraint(
            "legs = public.ride_direction_legs(direction)", name=op.f("ck_ride_requests_legs")
        ),
        postgresql.ExcludeConstraint(
            (sa.column("event_id"), "="),
            (sa.column("passenger_id"), "="),
            (sa.column("legs"), "&&"),
            name="ex_ride_requests_open",
            using="gist",
            where=sa.text("status = 'open'"),
        ),
        *_party("ride_requests", "passenger_id"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ride_requests")),
        sa.UniqueConstraint("id", "event_id", "passenger_id", name=op.f("uq_ride_requests_id")),
    )
    op.create_index(op.f("ix_ride_requests_passenger_id"), "ride_requests", ["passenger_id"])
    op.create_index(
        op.f("ix_ride_requests_pickup_area_point"),
        "ride_requests",
        ["pickup_area_point"],
        postgresql_using="gist",
    )


def _create_bookings() -> None:
    op.create_table(
        "bookings",
        _id("id"),
        _id("offer_id"),
        _id("event_id"),
        _id("passenger_id"),
        _id("request_id", nullable=True),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("legs", postgresql.INT4RANGE(), nullable=False),
        sa.Column("seats", sa.Integer(), nullable=False),
        sa.Column("accompanying_minors", sa.Integer(), nullable=False),
        _point("pickup_point", nullable=True),
        _point("pickup_area_point", nullable=True),
        sa.Column("status", _enum("booking_status"), nullable=False),
        sa.Column("initiated_by", _enum("booking_party"), nullable=False),
        _instant("created_at"),
        _instant("decided_at", nullable=True),
        _instant("cancelled_at", nullable=True),
        sa.CheckConstraint("seats BETWEEN 1 AND 8", name=op.f("ck_bookings_seats")),
        sa.CheckConstraint(
            "accompanying_minors BETWEEN 0 AND seats - 1", name=op.f("ck_bookings_minors")
        ),
        sa.CheckConstraint(
            "request_id IS NULL OR pickup_point IS NULL", name=op.f("ck_bookings_pickup")
        ),
        *_party("bookings", "passenger_id"),
        sa.ForeignKeyConstraint(
            ["offer_id", "event_id"],
            ["ride_offers.id", "ride_offers.event_id"],
            name=op.f("fk_bookings_offer_id_ride_offers"),
        ),
        sa.ForeignKeyConstraint(
            ["request_id", "event_id", "passenger_id"],
            ["ride_requests.id", "ride_requests.event_id", "ride_requests.passenger_id"],
            name=op.f("fk_bookings_request_id_ride_requests"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bookings")),
    )
    op.create_index(op.f("ix_bookings_passenger_id"), "bookings", ["passenger_id"])
    op.create_index(op.f("ix_bookings_request_id"), "bookings", ["request_id"])
    op.create_index(
        "uq_bookings_active",
        "bookings",
        ["offer_id", "passenger_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'accepted')"),
    )


def _create_commitments() -> None:
    op.create_table(
        "event_commitments",
        _id("id"),
        _id("event_id"),
        _id("member_id"),
        sa.Column("legs", postgresql.INT4RANGE(), nullable=False),
        sa.Column("kind", _enum("commitment_kind"), nullable=False),
        _id("offer_id", nullable=True),
        _id("booking_id", nullable=True),
        sa.CheckConstraint(
            "num_nonnulls(offer_id, booking_id) = 1", name=op.f("ck_event_commitments_source")
        ),
        postgresql.ExcludeConstraint(
            (sa.column("event_id"), "="),
            (sa.column("member_id"), "="),
            (sa.column("legs"), "&&"),
            name="ex_event_commitments_leg",
            using="gist",
        ),
        sa.ForeignKeyConstraint(
            ["event_id"],
            ["church_events.id"],
            name=op.f("fk_event_commitments_event_id_church_events"),
        ),
        sa.ForeignKeyConstraint(
            ["member_id"], ["users.id"], name=op.f("fk_event_commitments_member_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["offer_id"],
            ["ride_offers.id"],
            name=op.f("fk_event_commitments_offer_id_ride_offers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["booking_id"],
            ["bookings.id"],
            name=op.f("fk_event_commitments_booking_id_bookings"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_event_commitments")),
        sa.UniqueConstraint("offer_id", name=op.f("uq_event_commitments_offer_id")),
        sa.UniqueConstraint("booking_id", name=op.f("uq_event_commitments_booking_id")),
    )


def upgrade() -> None:
    for name in ENUMS:
        _enum(name).create(op.get_bind())
    op.execute(DIRECTION_LEGS)
    _create_member_tables()
    _create_offers()
    _create_requests()
    _create_bookings()
    _create_commitments()
    for statement in (SYNC_OFFER, SYNC_BOOKING, CHECK_LEGS, *TRIGGERS):
        op.execute(statement)
    for table, privileges in GRANTS.items():
        op.execute(f"GRANT {privileges} ON {table} TO carona_app")
    # A check constraint and a trigger call it with the application's own privileges.
    op.execute("GRANT EXECUTE ON FUNCTION ride_direction_legs(ride_direction) TO carona_app")


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_table(table)
    for function in FUNCTIONS:
        op.execute(f"DROP FUNCTION public.{function}")
    for name in reversed(ENUMS):
        _enum(name).drop(op.get_bind())
