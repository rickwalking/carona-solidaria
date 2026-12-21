"""Baseline: pgmq queues and the app role's grants

Revision ID: 0001
Revises:

The database image has already created the extensions and both roles (they need a
superuser, see docker/db/initdb). This migration runs as `carona_owner`.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Literals on purpose: a migration must not change when application constants do.
QUEUES = ("domain_events", "domain_events_dlq", "jobs", "jobs_dlq")


def _on_database(statement: str) -> None:
    """Run a GRANT/REVOKE on the current database, whatever its name."""
    op.execute(f"DO $$ BEGIN EXECUTE format('{statement}', current_database()); END $$")


def upgrade() -> None:
    # The app role connects and nothing else at database level: PUBLIC may create
    # temporary tables by default, which is DDL.
    _on_database("REVOKE ALL ON DATABASE %I FROM PUBLIC")
    _on_database("GRANT CONNECT ON DATABASE %I TO carona_app")
    op.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
    op.execute("GRANT USAGE ON SCHEMA public TO carona_app")

    # No default privileges for the app: each migration grants its own tables, so a
    # forgotten grant fails loudly instead of a forgotten revoke failing silently
    # (ADR 0011). Functions are closed to PUBLIC, because SECURITY DEFINER ones will come.
    op.execute("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC")

    op.execute("GRANT USAGE ON SCHEMA pgmq TO carona_app")
    op.execute("GRANT SELECT ON pgmq.meta TO carona_app")
    for queue in QUEUES:
        op.execute(f"SELECT pgmq.create('{queue}')")
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON pgmq.q_{queue} TO carona_app")
        op.execute(f"GRANT SELECT, INSERT ON pgmq.a_{queue} TO carona_app")
        op.execute(f"GRANT SELECT ON SEQUENCE pgmq.q_{queue}_msg_id_seq TO carona_app")


def downgrade() -> None:
    for queue in reversed(QUEUES):
        op.execute(f"SELECT pgmq.drop_queue('{queue}')")
    op.execute("REVOKE SELECT ON pgmq.meta FROM carona_app")
    op.execute("REVOKE USAGE ON SCHEMA pgmq FROM carona_app")

    op.execute("ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC")

    op.execute("REVOKE USAGE ON SCHEMA public FROM carona_app")
    op.execute("GRANT USAGE ON SCHEMA public TO PUBLIC")
    _on_database("REVOKE CONNECT ON DATABASE %I FROM carona_app")
    _on_database("GRANT CONNECT, TEMPORARY ON DATABASE %I TO PUBLIC")
