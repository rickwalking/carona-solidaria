"""The notifications side of the worker, on top of a `Server`: it takes the messages from the
queue in order, and pushes to a fake."""

import uuid
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.membership.models import Member
from app.modules.notifications.models import Delivery, Device, InboxItem, Platform, WaitingNotice
from app.modules.notifications.service import NotificationTasks
from app.shared.events import Message, publish
from app.shared.ids import new_id
from app.worker.registry import Registry
from app.worker.subscriptions import subscribe_notifications
from tests.helpers.clock import FakeClock
from tests.helpers.push import FakePush, RecordingAlerts
from tests.helpers.rides import HOUR, Rides
from tests.helpers.server import Server

MINUTE = timedelta(minutes=1)


class Notices:
    # Set by `at_noon`.
    rides: Rides

    def __init__(self, server: Server, clock: FakeClock) -> None:
        self.server, self.clock = server, clock
        self.alerts = RecordingAlerts()
        self._handled = 0
        self.use(FakePush())

    def use(self, push: FakePush | None) -> None:
        """Start the worker again, with this push service."""
        self.push = push or FakePush()
        self.tasks = NotificationTasks(push, self.alerts, self.clock)
        self.registry = Registry()
        subscribe_notifications(self.registry, self.tasks)

    @classmethod
    async def at_noon(cls, rides: Rides) -> Notices:
        """Tomorrow at 12:00 in Sao Paulo, two days before the event."""
        rides.clock.current = (rides.clock.now() + timedelta(days=1)).replace(hour=15, minute=0)
        rides.event = await rides.new_event(starts_in=timedelta(days=2))
        notices = cls(rides, rides.clock)
        notices.rides = rides
        return notices

    # --- arranging ----------------------------------------------------------------------

    async def phone(self, member: Member, name: str | None = None) -> str:
        token = f"ExponentPushToken[{name or member.id}]"
        await self.server.add(
            Device(
                id=new_id(),
                user_id=member.id,
                expo_push_token=token,
                platform=Platform.ANDROID,
                last_seen_at=self.clock.now(),
            )
        )
        return token

    async def member(self, **who: Any) -> Member:
        """With a phone."""
        member = await self.rides.member(**who)
        await self.phone(member)
        return member

    async def block(self, one: Member, other: Member) -> None:
        # As the migration role: the application gets the grant with CS-010.
        await self.server.execute_as_owner(
            "INSERT INTO member_blocks VALUES (:one, :other, now())", one=one.id, other=other.id
        )

    async def change(self, member: Member, **columns: Any) -> None:
        changes = ", ".join(f"{column} = :{column}" for column in columns)
        await self.server.execute(
            f"UPDATE users SET {changes} WHERE id = :id",  # noqa: S608 -- column names of the tests (CS-009)
            id=member.id,
            **columns,
        )

    # --- running ------------------------------------------------------------------------

    async def deliver(self, *, again: bool = False) -> None:
        """Handle what is new on the queue, or `again` everything."""
        async with self.server.sessions() as session:
            query = "SELECT msg_id, message FROM pgmq.q_domain_events WHERE msg_id > :id ORDER BY 1"
            rows = (await session.execute(text(query), {"id": 0 if again else self._handled})).all()
        for row in rows:
            self._handled = max(self._handled, row.msg_id)
            if row.message["type"] != "MemberSuspended":
                await self.handle(row.message)

    async def forget_queue(self) -> None:
        """What was published until now is not part of the test."""
        query = "SELECT coalesce(max(msg_id), 0) FROM pgmq.q_domain_events"
        self._handled = await self.server.scalar(query)

    async def handle(self, body: Any) -> None:
        message, subscriptions = self.registry.resolve(body)
        for subscription in subscriptions:
            await self.server.work(subscription.handler, message)

    async def publish(self, message: Message) -> None:
        async with self.server.sessions.begin() as session:
            await publish(session, [message])
        await self.deliver()

    async def run(self, task: Callable[[AsyncSession], Awaitable[None]]) -> None:
        await self.server.work(task)

    # --- looking ------------------------------------------------------------------------

    async def _all[T: (Delivery, InboxItem, WaitingNotice, Device)](
        self, model: type[T]
    ) -> Sequence[T]:
        async with self.server.sessions() as session:
            return (await session.scalars(select(model).order_by(model.id))).all()

    async def deliveries(self) -> Sequence[Delivery]:
        return await self._all(Delivery)

    async def delivery(self) -> Delivery:
        (row,) = await self.deliveries()
        return row

    async def statuses(self) -> list[str]:
        return [row.status.value for row in await self.deliveries()]

    async def inbox(self) -> set[tuple[uuid.UUID, str, uuid.UUID]]:
        """(recipient, kind, ref) of every item. Fails if any is there twice."""
        rows = [(i.user_id, i.kind.value, i.ref_id) for i in await self._all(InboxItem)]
        assert len(rows) == len(set(rows))
        return set(rows)

    async def inbox_items(self) -> Sequence[InboxItem]:
        return await self._all(InboxItem)

    async def waiting(self) -> list[tuple[uuid.UUID, str]]:
        rows = await self._all(WaitingNotice)
        return [(w.recipient_id, w.kind.value) for w in rows if w.closed_at is None]

    async def devices(self) -> list[str]:
        return [device.expo_push_token for device in await self._all(Device)]

    def pushed(self) -> list[tuple[str, str]]:
        """(member, title) of every push, without order."""
        return sorted((token[18:-1], title) for token, title in self._sent())

    def _sent(self) -> list[tuple[str, str]]:
        return [(message.token, message.title) for message in self.push.messages]

    def local(self, hour: int, *, days: int = 0) -> datetime:
        """That hour in Sao Paulo, on the clock's (UTC) day."""
        day = self.clock.now().replace(hour=0, minute=0)
        return day + timedelta(days=days) + (hour + 3) * HOUR
