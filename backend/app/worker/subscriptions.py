"""The one place that connects the contexts' handlers and tasks to the worker."""

from datetime import timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import build_apple
from app.core.purge_ledger import build_purge_ledger
from app.core.push import build_push_client
from app.core.settings import WorkerSettings
from app.core.system.audit import purge_old_entries
from app.core.system.idempotency import purge_idempotency_keys
from app.modules.caronas import service as caronas
from app.modules.events.service import EventCancelled, EventPublished, EventRescheduled
from app.modules.membership import service as membership
from app.modules.notifications.service import NotificationTasks
from app.personal_data import build_holders
from app.shared.clock import SystemClock
from app.worker.alerts import Alerts
from app.worker.dead_letters import purge_discarded
from app.worker.registry import Registry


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


def subscribe_notifications(registry: Registry, tasks: NotificationTasks) -> None:
    async def on_event_cancelled(session: AsyncSession, event: EventCancelled) -> None:
        """One transaction: once the rides have ended, nothing tells whose they were."""
        rides = caronas.RideDirectory.on(session, SystemClock())
        participants = await rides.participants(event.church_event_id)
        await caronas.on_event_cancelled(session, event)
        await tasks.tell_event_cancelled(session, event, participants)

    registry.subscribe(EventCancelled, on_event_cancelled)
    registry.subscribe(EventPublished, tasks.on_event_published)
    registry.subscribe(EventRescheduled, tasks.on_event_rescheduled)
    registry.subscribe(membership.MemberOnboarded, tasks.on_member_onboarded)
    registry.subscribe(membership.MemberApproved, tasks.on_member_approved)
    registry.subscribe(membership.MemberRejected, tasks.on_member_rejected)
    registry.subscribe(membership.RoleGranted, tasks.on_role_granted)
    registry.subscribe(membership.DeletionStepFailed, tasks.on_deletion_step_failed)
    registry.subscribe(caronas.SeatRequested, tasks.on_seat_requested)
    registry.subscribe(caronas.RideInvited, tasks.on_ride_invited)
    registry.subscribe(caronas.BookingAccepted, tasks.on_booking_accepted)
    registry.subscribe(caronas.BookingDeclined, tasks.on_booking_declined)
    registry.subscribe(caronas.BookingCancelled, tasks.on_booking_cancelled)
    registry.subscribe(caronas.RideOfferCreated, tasks.on_offer_created)
    registry.subscribe(caronas.RideOfferChanged, tasks.on_offer_changed)
    registry.subscribe(caronas.RideOfferCancelled, tasks.on_offer_cancelled)
    registry.subscribe(caronas.RideRequestCreated, tasks.on_request_created)
    registry.subscribe(caronas.SearchLimitReached, tasks.on_search_limit_reached)
    registry.subscribe(caronas.NoShowReported, tasks.on_no_show_reported)
    registry.subscribe(membership.MemberReported, tasks.on_member_reported)
    registry.subscribe(membership.ReturningMemberRecognized, tasks.on_returning_member_recognized)
    registry.every(timedelta(minutes=1), "release-waiting-notices", tasks.release_waiting)
    registry.every(timedelta(minutes=1), "remind-of-rides", tasks.remind)
    registry.every(timedelta(minutes=1), "resolve-stale-pushes", tasks.resolve_stale)
    registry.every(timedelta(minutes=15), "check-push-receipts", tasks.check_receipts)
    registry.every(timedelta(hours=1), "warn-expiring-accounts", tasks.warn_expiring_accounts)
    registry.every(timedelta(days=1), "report-push-outcomes", tasks.report_outcomes)
    registry.every(timedelta(days=1), "delete-old-notices", tasks.delete_old)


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
    registry.subscribe(membership.CheckReturningMember, deletion.check_returning_member)
    registry.every(timedelta(days=1), "forget-old-reports", membership.forget_old_reports)
    registry.every(timedelta(hours=1), "purge-idempotency-keys", purge_idempotency_keys)
    registry.every(timedelta(days=1), "purge-audit-log", purge_old_entries)
    registry.every(timedelta(days=1), "purge-discarded-messages", purge_discarded)
    registry.subscribe(membership.MemberSuspended, caronas.on_member_suspended)
    registry.subscribe(membership.MemberBlockedMember, caronas.on_member_blocked)
    registry.every(timedelta(minutes=15), "complete-bookings", caronas.complete_bookings)
    registry.every(timedelta(minutes=1), "expire-pending-bookings", caronas.expire_pending_bookings)
    # The checks run before the expiry: after a long outage, they must see what it cleans up.
    registry.every(timedelta(days=1), "check-exact-points", caronas.check_exact_points)
    registry.every(timedelta(days=1), "check-commitments", caronas.check_commitments)
    registry.every(timedelta(minutes=15), "expire-exact-points", caronas.expire_exact_points)
    registry.every(timedelta(days=1), "delete-nearby-records", caronas.delete_nearby_records)
    subscribe_notifications(
        registry, NotificationTasks(build_push_client(settings, http), Alerts(), SystemClock())
    )
    return registry
