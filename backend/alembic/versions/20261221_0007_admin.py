"""Admin console: sessions, audit log and the retention of discarded messages

Revision ID: 0007
Revises: 0005
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0007"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ARCHIVES = ("pgmq.a_domain_events_dlq", "pgmq.a_jobs_dlq")


def upgrade() -> None:
    instant = sa.DateTime(timezone=True)
    op.create_table(
        "admin_sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", instant, nullable=False),
        sa.Column("expires_at", instant, nullable=False),
        sa.Column("revoked_at", instant, nullable=True),
        sa.Column("authenticated_at", instant, nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_admin_sessions_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_admin_sessions")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_admin_sessions_token_hash")),
    )
    op.create_index(op.f("ix_admin_sessions_user_id"), "admin_sessions", ["user_id"])
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON admin_sessions TO carona_app")

    op.create_table(
        "admin_audit_log",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("target_type", sa.String(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=True),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("ip", sa.String(), nullable=True),
        sa.Column("user_agent", sa.String(), nullable=True),
        sa.Column("created_at", instant, nullable=False),
        sa.ForeignKeyConstraint(
            ["actor_id"], ["users.id"], name=op.f("fk_admin_audit_log_actor_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_admin_audit_log")),
    )
    op.create_index(op.f("ix_admin_audit_log_actor_id"), "admin_audit_log", ["actor_id"])
    op.create_index(op.f("ix_admin_audit_log_created_at"), "admin_audit_log", ["created_at", "id"])
    # The app cannot rewrite what happened: it may only clear the origin (account purge) and
    # delete (the one-year retention).
    op.execute("GRANT SELECT, INSERT, DELETE ON admin_audit_log TO carona_app")
    op.execute("GRANT UPDATE (ip, user_agent) ON admin_audit_log TO carona_app")

    for archive in ARCHIVES:
        op.execute(f"GRANT DELETE ON {archive} TO carona_app")


def downgrade() -> None:
    for archive in ARCHIVES:
        op.execute(f"REVOKE DELETE ON {archive} FROM carona_app")
    op.drop_table("admin_audit_log")
    op.drop_table("admin_sessions")
