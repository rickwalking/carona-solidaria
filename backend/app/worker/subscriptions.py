"""The one place that connects the contexts' handlers and tasks to the worker."""

from datetime import timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import build_apple
from app.core.purge_ledger import build_purge_ledger
from app.core.settings import WorkerSettings
from app.core.system.audit import purge_old_entries
from app.core.system.idempotency import purge_idempotency_keys
from app.modules.caronas import service as caronas
from app.modules.events.service import EventCancelled
from app.modules.membership import service as membership
from app.personal_data import build_holders
from app.shared.clock import SystemClock
from app.shared.events import DomainEvent
from app.worker.dead_letters import purge_discarded
from app.worker.registry import Registry

# TODO(CS-009): Notifications reacts to these. Replace `discard_until_cs_009` with its handlers,
# event by event, and delete it together with this list.
AWAITING_NOTIFICATIONS: tuple[type[DomainEvent], ...] = (
    caronas.RideOfferCreated,
    caronas.RideOfferChanged,
    caronas.RideOfferCancelled,
    caronas.RideRequestCreated,
    caronas.SeatRequested,
    caronas.RideInvited,
    caronas.BookingAccepted,
    caronas.BookingDeclined,
    caronas.BookingCancelled,
)


async def discard_until_cs_009(session: AsyncSession, event: DomainEvent) -> None:
    """TEMPORARY: does nothing, on purpose, and logs nothing. Without a handler these events
    would be retried, dead-lettered and alerted on."""


def build_deletion_tasks(
    settings: WorkerSettings, http: httpx.AsyncClient
) -> membership.DeletionTasks:
    clock = SystemClock()
    return membership.DeletionTasks(
        build_holders(),
        build_apple(settings, http, clock),
        build_purge_ledger(settings, http, clock),
        settings.subject_hash_pepper,
        clock,
    )


def build_registry(settings: WorkerSettings, http: httpx.AsyncClient) -> Registry:
    """Contexts expose handlers, tasks and their event classes through `service`:

    registry.subscribe(caronas.BookingAccepted, notifications.on_booking_accepted)
    registry.every(timedelta(minutes=5), "expire-pending-bookings", caronas.expire_pending)
    """
    registry = Registry()
    deletion = build_deletion_tasks(settings, http)
    registry.subscribe(membership.ContinueDeletion, deletion.continue_deletion)
    registry.every(timedelta(minutes=1), "run-deletion-steps", deletion.run_due_steps)
    registry.every(timedelta(hours=1), "purge-accounts", deletion.purge_due_accounts)
    registry.every(timedelta(days=1), "forget-subject-hashes", deletion.forget_subject_hashes)
    registry.every(timedelta(hours=1), "delete-expired-sessions", deletion.delete_expired_sessions)
    registry.every(timedelta(hours=1), "purge-idempotency-keys", purge_idempotency_keys)
    registry.every(timedelta(days=1), "purge-audit-log", purge_old_entries)
    registry.every(timedelta(days=1), "purge-discarded-messages", purge_discarded)
    registry.subscribe(EventCancelled, caronas.on_event_cancelled)
    registry.subscribe(membership.MemberSuspended, caronas.on_member_suspended)
    registry.every(timedelta(minutes=1), "expire-pending-bookings", caronas.expire_pending_bookings)
    # The checks run before the expiry: after a long outage, they must see what it cleans up.
    registry.every(timedelta(days=1), "check-exact-points", caronas.check_exact_points)
    registry.every(timedelta(days=1), "check-commitments", caronas.check_commitments)
    registry.every(timedelta(minutes=15), "expire-exact-points", caronas.expire_exact_points)
    registry.every(timedelta(days=1), "delete-nearby-records", caronas.delete_nearby_records)
    for event in AWAITING_NOTIFICATIONS:
        registry.subscribe(event, discard_until_cs_009)
    return registry
