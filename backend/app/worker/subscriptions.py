"""The one place that connects the contexts' handlers and tasks to the worker."""

from app.worker.registry import Registry


def build_registry() -> Registry:
    """Contexts expose handlers, tasks and their event classes through `service`:

    registry.subscribe(caronas.BookingAccepted, notifications.on_booking_accepted)
    registry.every(timedelta(minutes=5), "expire-pending-bookings", caronas.expire_pending)
    """
    return Registry()
