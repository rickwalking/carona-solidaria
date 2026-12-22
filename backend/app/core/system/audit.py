"""The admin audit log: who did what to which record (plan section 5, OPEN-6).

`record` writes in the caller's transaction, so an action and its entry exist together or not
at all. The details pass an allowlist: an unknown name or a value that could be free text is
a programming error, and it undoes the action.
"""

import uuid
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import Cursor
from app.core.system.models import AuditEntry
from app.core.system.repository import AuditRepository
from app.shared.clock import SystemClock

RETENTION = timedelta(days=365)
USER_AGENT_LENGTH = 200


class AuditAction(StrEnum):
    SIGNED_IN = "signed_in"
    MEMBER_APPROVED = "member_approved"
    MEMBER_REJECTED = "member_rejected"
    MEMBER_RESET = "member_reset"
    MEMBER_SUSPENDED = "member_suspended"
    MEMBER_REACTIVATED = "member_reactivated"
    MEMBER_COHORT_CHANGED = "member_cohort_changed"
    MEMBER_DELETION_REQUESTED = "member_deletion_requested"
    ROLE_CHANGED = "role_changed"
    SESSIONS_REVOKED = "sessions_revoked"
    FIRST_ADMIN_CREATED = "first_admin_created"
    APPLE_REVOCATION = "apple_revocation"
    EVENT_CREATED = "event_created"
    EVENT_EDITED = "event_edited"
    EVENT_CANCELLED = "event_cancelled"
    EVENT_COHORT_CHANGED = "event_cohort_changed"
    DEAD_LETTER_REPLAYED = "dead_letter_replayed"
    DEAD_LETTER_DISCARDED = "dead_letter_discarded"
    REPORT_REVIEWED = "report_reviewed"
    REPORT_ACTIONED = "report_actioned"
    NOTES_HIDDEN = "notes_hidden"
    NOTES_SHOWN = "notes_shown"


class AuditTarget(StrEnum):
    MEMBER = "member"
    EVENT = "event"
    # The id is the message's `event_id`, when it has one.
    MESSAGE = "message"
    REPORT = "report"
    OFFER = "offer"
    REQUEST = "request"


class AppleRevocation(StrEnum):
    """What became of the member's Apple authorization when the account was deleted."""

    # The member signed in with Apple, and we hold no authorization any more. It may have been
    # revoked before, or Apple never gave us one.
    REVOKED = "revoked"
    # The member never signed in with Apple.
    NOT_NEEDED = "not_needed"
    FAILED = "failed"


# Values under these names. Everything else is refused, whatever its value.
_VALUE_NAMES = frozenset({"status", "role", "is_test", "outcome", "queue", "message_number"})
# The only field names that may be listed as changed.
_FIELD_NAMES = frozenset(
    {"title", "description", "starts_at", "ends_at", "venue_name", "venue_point"}
)


class UnsafeAuditValueError(TypeError):
    """Not allowed in the audit log. The message never includes the value."""


@dataclass(frozen=True, slots=True)
class Actor:
    """Who acts, and from where. No id for the command line and the worker."""

    id: uuid.UUID | None = None
    ip: str | None = None
    user_agent: str | None = None


SYSTEM = Actor()


@dataclass(frozen=True, slots=True)
class Change:
    """One action on one record. `before` and `after` hold states; `fields` holds names only."""

    action: AuditAction
    target: AuditTarget
    target_id: uuid.UUID | None
    before: Mapping[str, object] | None = None
    after: Mapping[str, object] | None = None
    fields: Collection[str] = ()


def _values(values: Mapping[str, object]) -> dict[str, str | int | bool]:
    safe: dict[str, str | int | bool] = {}
    for name, value in values.items():
        if name not in _VALUE_NAMES:
            raise UnsafeAuditValueError("name is not on the audit allowlist")
        # Not `str`: only an enum proves that the text is ours.
        if isinstance(value, StrEnum):
            safe[name] = value.value
        elif isinstance(value, bool | int):
            safe[name] = value
        else:
            raise UnsafeAuditValueError(f"{type(value).__name__} is not allowed in the audit log")
    return safe


def to_payload(change: Change) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    if change.before is not None:
        payload["before"] = _values(change.before)
    if change.after is not None:
        payload["after"] = _values(change.after)
    if change.fields:
        if not _FIELD_NAMES.issuperset(change.fields):
            raise UnsafeAuditValueError("field is not on the audit allowlist")
        payload["fields"] = sorted(change.fields)
    return payload


def _printable(user_agent: str | None) -> str | None:
    if user_agent is None:
        return None
    return "".join(c for c in user_agent if c.isprintable())[:USER_AGENT_LENGTH]


async def record(session: AsyncSession, actor: Actor, change: Change, now: datetime) -> None:
    """Add the entry to the caller's transaction."""
    await AuditRepository(session).add(
        AuditEntry(
            actor_id=actor.id,
            action=change.action.value,
            target_type=change.target.value,
            target_id=change.target_id,
            payload=to_payload(change),
            ip=actor.ip,
            user_agent=_printable(actor.user_agent),
            created_at=now,
        )
    )


async def list_entries(
    session: AsyncSession, cursor: str | None, limit: int
) -> tuple[Sequence[AuditEntry], str | None]:
    """The newest first, and the cursor of the next page."""
    after = None if cursor is None else Cursor.decode(cursor)
    entries = await AuditRepository(session).newest(after, limit + 1)
    page = entries[:limit]
    more = len(entries) > limit
    return page, Cursor(page[-1].created_at, page[-1].id).encode() if more else None


async def purge_old_entries(session: AsyncSession) -> None:
    """Periodic task: entries are kept for a year."""
    await AuditRepository(session).delete_before(SystemClock().now() - RETENTION)


async def export_actor_entries(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    """For the export: what a coordinator did, with the address and browser we kept, and what
    was done to the member's own account. Neither says who the other person is.
    """
    repository = AuditRepository(session)
    return {
        "actions": [
            {
                "created_at": entry.created_at,
                "action": entry.action,
                "ip": entry.ip,
                "user_agent": entry.user_agent,
            }
            for entry in await repository.by_actor(member_id)
        ],
        "done_to_the_account": [
            {"created_at": entry.created_at, "action": entry.action}
            for entry in await repository.by_target(member_id)
        ],
    }


async def forget_actor(session: AsyncSession, member_id: uuid.UUID) -> None:
    """For the purge: the entries stay, pointing at the tombstone. The caller commits."""
    await AuditRepository(session).forget_origin(member_id)
