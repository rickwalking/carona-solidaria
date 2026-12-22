"""Operational tables."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, Index, SmallInteger, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.shared.orm import Base, UUIDPrimaryKey


class WorkerHeartbeat(Base):
    """One row, updated by the worker while it runs. `/ready` fails when it goes stale."""

    __tablename__ = "worker_heartbeat"
    __table_args__ = (CheckConstraint("id = 1", name="single_row"),)

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    beat_at: Mapped[datetime]


class IdempotencyKey(Base):
    """The answer to a member's mutation, kept for 24 hours to answer its repetitions."""

    __tablename__ = "idempotency_keys"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    key: Mapped[str] = mapped_column(primary_key=True)
    request_hash: Mapped[bytes]
    # 0 until the request is answered, which no other transaction ever sees.
    response_status: Mapped[int] = mapped_column(SmallInteger)
    response_body: Mapped[Any | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class AuditEntry(UUIDPrimaryKey, Base):
    """What someone did in the admin console, kept for a year. Written by `audit.record` only.

    `payload` holds states and field names, never personal data. `ip` and `user_agent` are the
    actor's own, and the purge of the actor's account clears them.
    """

    __tablename__ = "admin_audit_log"
    __table_args__ = (Index(None, "created_at", "id"),)

    # Null for the command line and the worker.
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), index=True)
    action: Mapped[str]
    target_type: Mapped[str]
    # No foreign key: it can be a member, an event or a queue message.
    target_id: Mapped[uuid.UUID | None]
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    ip: Mapped[str | None]
    user_agent: Mapped[str | None]
    created_at: Mapped[datetime]
