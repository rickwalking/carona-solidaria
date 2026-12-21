"""Account deletion: request, steps, tombstones and the grants that the purge needs

Revision ID: 0005
Revises: 0003
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0005"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
OLD_STATUSES = ("pending", "approved", "rejected", "suspended", "purged")
NEW_STATUSES = ("pending", "approved", "rejected", "suspended", "deletion_requested", "purged")
STEP_STATUS = postgresql.ENUM(
    "pending", "done", "failed", name="deletion_step_status", create_type=False
)
# What the purge and the cleanup of expired sessions delete. Never `users`.
PURGED_TABLES = ("identities", "consents", "refresh_tokens")


def _rebuild_member_status(values: tuple[str, ...]) -> None:
    """Postgres can neither drop an enum value, nor use a new one in the transaction that
    added it. The table is small, so rewriting the column is fine."""
    op.execute("ALTER TYPE member_status RENAME TO member_status_old")
    postgresql.ENUM(*values, name="member_status").create(op.get_bind())
    op.execute(
        "ALTER TABLE users ALTER COLUMN status TYPE member_status USING status::text::member_status"
    )
    op.execute("DROP TYPE member_status_old")


def upgrade() -> None:
    op.drop_constraint(op.f("ck_users_suspension"), "users", type_="check")
    _rebuild_member_status(NEW_STATUSES)
    status = postgresql.ENUM(*NEW_STATUSES, name="member_status", create_type=False)

    instant = sa.DateTime(timezone=True)
    op.add_column("users", sa.Column("pending_since", instant, server_default=sa.func.now()))
    op.execute("UPDATE users SET pending_since = created_at")
    op.alter_column("users", "pending_since", nullable=False)
    op.add_column("users", sa.Column("status_before_deletion", status, nullable=True))
    op.add_column("users", sa.Column("deletion_requested_at", instant, nullable=True))
    op.add_column("users", sa.Column("purge_due_at", instant, nullable=True))
    op.add_column("users", sa.Column("purged_at", instant, nullable=True))
    # Tombstones exist here only after a downgrade, which drops the exact time.
    op.execute("UPDATE users SET purged_at = updated_at WHERE status = 'purged'")
    op.add_column("users", sa.Column("sso_subject_hashes", sa.ARRAY(sa.String()), nullable=True))
    op.create_check_constraint(
        op.f("ck_users_suspension"),
        "users",
        "(coalesce(status_before_deletion, status) = 'suspended')"
        " = (suspension_reason IS NOT NULL)",
    )
    op.create_check_constraint(
        op.f("ck_users_deletion"),
        "users",
        "CASE WHEN status = 'deletion_requested' THEN num_nonnulls("
        "status_before_deletion, deletion_requested_at, purge_due_at) = 3"
        " ELSE status_before_deletion IS NULL AND purge_due_at IS NULL END",
    )
    op.create_check_constraint(
        op.f("ck_users_tombstone"),
        "users",
        "CASE WHEN status = 'purged' THEN purged_at IS NOT NULL"
        " AND num_nonnulls(name, phone, birth_date, email) = 0"
        " ELSE purged_at IS NULL AND sso_subject_hashes IS NULL END",
    )
    op.add_column("identities", sa.Column("signed_in_at", instant, nullable=True))
    op.execute("UPDATE identities SET signed_in_at = created_at")

    STEP_STATUS.create(op.get_bind())
    op.create_table(
        "deletion_steps",
        sa.Column("member_id", sa.Uuid(), nullable=False),
        sa.Column("step", sa.String(), nullable=False),
        sa.Column("status", STEP_STATUS, nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", instant, nullable=False),
        sa.Column("claim_id", sa.Uuid(), nullable=True),
        sa.Column("last_error", sa.String(), nullable=True),
        sa.Column("finished_at", instant, nullable=True),
        sa.ForeignKeyConstraint(
            ["member_id"], ["users.id"], name=op.f("fk_deletion_steps_member_id_users")
        ),
        sa.PrimaryKeyConstraint("member_id", "step", name=op.f("pk_deletion_steps")),
    )
    op.create_index(
        "ix_deletion_steps_due",
        "deletion_steps",
        ["next_attempt_at"],
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON deletion_steps TO carona_app")
    for table in PURGED_TABLES:
        op.execute(f"GRANT DELETE ON {table} TO carona_app")


def downgrade() -> None:
    for table in PURGED_TABLES:
        op.execute(f"REVOKE DELETE ON {table} FROM carona_app")
    op.drop_table("deletion_steps")
    STEP_STATUS.drop(op.get_bind())

    op.drop_column("identities", "signed_in_at")
    for name in ("tombstone", "deletion", "suspension"):
        op.drop_constraint(op.f(f"ck_users_{name}"), "users", type_="check")
    # The older code knows no pending deletion: the accounts get their status back.
    op.execute(
        "UPDATE users SET status = status_before_deletion WHERE status = 'deletion_requested'"
    )
    for column in (
        "sso_subject_hashes",
        "purged_at",
        "purge_due_at",
        "deletion_requested_at",
        "status_before_deletion",
        "pending_since",
    ):
        op.drop_column("users", column)
    _rebuild_member_status(OLD_STATUSES)
    op.create_check_constraint(
        op.f("ck_users_suspension"),
        "users",
        "(status = 'suspended') = (suspension_reason IS NOT NULL)",
    )
