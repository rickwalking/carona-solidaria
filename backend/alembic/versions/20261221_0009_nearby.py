"""Nearby search: daily quota and who was shown to whom

Revision ID: 0009
Revises: 0006
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# 0007 and 0008 belong to stories that are not merged yet: whoever lands second re-points
# `down_revision`, so that there is one head.
revision: str = "0009"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

GRANTS = {
    "api_quotas": "SELECT, INSERT, UPDATE, DELETE",
    "nearby_exposure": "SELECT, INSERT, DELETE",
}


def upgrade() -> None:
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
    for table in reversed(GRANTS):
        op.drop_table(table)
