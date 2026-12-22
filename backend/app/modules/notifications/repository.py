"""Notifications queries."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from datetime import datetime
from itertools import batched

from sqlalchemy import delete, exists, func, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import Cursor
from app.modules.notifications.models import (
    DISCOVERY_INTERVAL,
    MAX_DEVICES,
    REMINDERS,
    Category,
    Delivery,
    DeliveryStatus,
    Device,
    InboxItem,
    Notice,
    NoticeKind,
    Platform,
    WaitingNotice,
)
from app.shared.ids import new_id

# Rows per INSERT: Postgres takes 32767 parameters in one statement.
CHUNK = 500
_DISCOVERIES = [kind for kind in NoticeKind if kind.category is Category.DISCOVERY]


class NotificationsRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def commit(self) -> None:
        await self._session.commit()

    # --- devices ------------------------------------------------------------------------

    async def register(
        self, member_id: uuid.UUID, token: str, platform: Platform, now: datetime
    ) -> None:
        """A known token moves to this member. Call it with the member locked."""
        values = {"user_id": member_id, "platform": platform, "last_seen_at": now}
        await self._session.execute(
            insert(Device)
            .values(id=new_id(), expo_push_token=token, **values)
            .on_conflict_do_update(index_elements=[Device.expo_push_token], set_=values)
        )
        newest = (
            select(Device.id)
            .where(Device.user_id == member_id)
            .order_by(Device.last_seen_at.desc(), Device.id.desc())
            .limit(MAX_DEVICES)
        )
        await self._session.execute(
            delete(Device).where(Device.user_id == member_id, Device.id.not_in(newest))
        )

    async def unregister(self, member_id: uuid.UUID, token: str) -> None:
        await self._session.execute(
            delete(Device).where(Device.user_id == member_id, Device.expo_push_token == token)
        )

    async def prune(self, device_id: uuid.UUID, seen_before: datetime) -> None:
        """Unless the app has registered the token again since."""
        await self._session.execute(
            delete(Device).where(Device.id == device_id, Device.last_seen_at <= seen_before),
            execution_options={"synchronize_session": False},
        )

    async def devices_of(self, member_ids: Collection[uuid.UUID]) -> Sequence[Device]:
        rows = await self._session.scalars(
            select(Device)
            .where(Device.user_id.in_(member_ids))
            .order_by(Device.id)
            .execution_options(populate_existing=True)
        )
        return rows.all()

    # --- inbox --------------------------------------------------------------------------

    async def add_to_inbox(
        self, notices: Sequence[Notice], now: datetime
    ) -> dict[tuple[uuid.UUID, uuid.UUID], uuid.UUID]:
        """The item of each (source, recipient), also of those that were there before."""
        ids: dict[tuple[uuid.UUID, uuid.UUID], uuid.UUID] = {}
        for chunk in batched(notices, CHUNK, strict=False):
            await self._session.execute(
                insert(InboxItem)
                .values(
                    [
                        {
                            "id": new_id(),
                            "user_id": notice.recipient_id,
                            "source_id": notice.source_id,
                            "kind": notice.kind,
                            "ref_id": notice.ref_id,
                            "created_at": now,
                        }
                        for notice in chunk
                    ]
                )
                .on_conflict_do_nothing(index_elements=["source_id", "user_id"])
            )
            pair = tuple_(InboxItem.source_id, InboxItem.user_id)
            rows = await self._session.execute(
                select(InboxItem.source_id, InboxItem.user_id, InboxItem.id).where(
                    pair.in_([(notice.source_id, notice.recipient_id) for notice in chunk])
                )
            )
            ids |= {(row.source_id, row.user_id): row.id for row in rows}
        return ids

    async def replace_reminders(self, reminders: Sequence[Notice], now: datetime) -> None:
        """A ride has one reminder in the inbox: the earlier one becomes the new one, unread and
        at the top. It keeps its id, which pushes that were sent carry."""
        for notice in reminders:
            await self._session.execute(
                update(InboxItem)
                .where(
                    InboxItem.user_id == notice.recipient_id,
                    InboxItem.kind == notice.kind,
                    InboxItem.ref_id == notice.ref_id,
                    InboxItem.source_id != notice.source_id,
                )
                .values(source_id=notice.source_id, created_at=now, read_at=None),
                execution_options={"synchronize_session": False},
            )

    async def last_reminded(
        self, ref_ids: Collection[uuid.UUID]
    ) -> dict[tuple[uuid.UUID, uuid.UUID], datetime]:
        """When each (ride, member) had a reminder. The push was claimed with the item."""
        rows = await self._session.execute(
            select(InboxItem.ref_id, InboxItem.user_id, InboxItem.created_at).where(
                InboxItem.ref_id.in_(ref_ids), InboxItem.kind.in_(REMINDERS)
            )
        )
        return {(row.ref_id, row.user_id): row.created_at for row in rows}

    async def list_inbox(
        self, member_id: uuid.UUID, *, since: datetime, after: Cursor | None, limit: int
    ) -> Sequence[InboxItem]:
        """The newest first."""
        query = select(InboxItem).where(
            InboxItem.user_id == member_id, InboxItem.created_at > since
        )
        if after is not None:
            position = tuple_(InboxItem.created_at, InboxItem.id)
            query = query.where(position < (after.at, after.id))
        rows = await self._session.scalars(
            query.order_by(InboxItem.created_at.desc(), InboxItem.id.desc()).limit(limit)
        )
        return rows.all()

    async def count_unread(self, member_id: uuid.UUID, *, since: datetime) -> int:
        count = await self._session.scalar(
            select(func.count()).where(
                InboxItem.user_id == member_id,
                InboxItem.created_at > since,
                InboxItem.read_at.is_(None),
            )
        )
        return count or 0

    async def mark_read(
        self, member_id: uuid.UUID, ids: Collection[uuid.UUID] | None, now: datetime
    ) -> None:
        """All of them without `ids`. Ids of other members change nothing."""
        query = update(InboxItem).where(InboxItem.user_id == member_id, InboxItem.read_at.is_(None))
        if ids is not None:
            query = query.where(InboxItem.id.in_(ids))
        await self._session.execute(query.values(read_at=now))

    # --- waiting ------------------------------------------------------------------------

    async def add_waiting(
        self, notices: Sequence[Notice], ride_id: uuid.UUID | None, now: datetime
    ) -> None:
        for chunk in batched(notices, CHUNK, strict=False):
            await self._session.execute(
                insert(WaitingNotice)
                .values(
                    [
                        {
                            "id": new_id(),
                            "source_id": notice.source_id,
                            "recipient_id": notice.recipient_id,
                            "kind": notice.kind,
                            "ref_id": notice.ref_id,
                            "is_test": notice.is_test,
                            "ride_id": ride_id,
                            "counterpart_id": notice.counterpart_id,
                            "inbox_id": notice.inbox_id,
                            "created_at": now,
                        }
                        for notice in chunk
                    ]
                )
                .on_conflict_do_nothing(index_elements=["source_id", "recipient_id"])
            )

    async def due_waiting(self, now: datetime, *, members: int) -> Sequence[WaitingNotice]:
        """Everything that `members` recipients may get now, the oldest first. Discoveries
        wait until the last one for the same member and event is old enough (EC-N1)."""
        recent = exists().where(
            Delivery.recipient_id == WaitingNotice.recipient_id,
            Delivery.ref_id == WaitingNotice.ref_id,
            Delivery.category == Category.DISCOVERY,
            Delivery.status != DeliveryStatus.FAILED,
            Delivery.created_at > now - DISCOVERY_INTERVAL,
        )
        is_due = WaitingNotice.closed_at.is_(None) & (
            WaitingNotice.kind.not_in(_DISCOVERIES) | ~recent
        )
        recipients = (
            select(WaitingNotice.recipient_id)
            .where(is_due)
            .distinct()
            .order_by(WaitingNotice.recipient_id)
            .limit(members)
        )
        rows = await self._session.scalars(
            select(WaitingNotice)
            .where(is_due, WaitingNotice.recipient_id.in_(recipients))
            .order_by(WaitingNotice.created_at, WaitingNotice.id)
            .execution_options(populate_existing=True)
        )
        return rows.all()

    async def wait_again(self, delivery: Delivery) -> None:
        """The push never left: forget it, and open the notices that it stood for."""
        await self._session.execute(
            update(WaitingNotice)
            .where(
                WaitingNotice.recipient_id == delivery.recipient_id,
                WaitingNotice.ref_id == delivery.ref_id,
                WaitingNotice.kind == delivery.kind,
                WaitingNotice.closed_at == delivery.claimed_at,
            )
            .values(closed_at=None),
            execution_options={"synchronize_session": False},
        )
        await self._session.delete(delivery)

    # --- deliveries ---------------------------------------------------------------------

    async def claim(
        self, pushes: Iterable[tuple[Notice, uuid.UUID]], now: datetime
    ) -> list[Delivery]:
        """New rows in `sending`, one per notice and device. A push that somebody claimed
        before is left out: it was sent, or the stale job takes care of it."""
        claimed: list[Delivery] = []
        for chunk in batched(pushes, CHUNK, strict=False):
            rows = await self._session.scalars(
                insert(Delivery)
                .values(
                    [
                        {
                            "id": new_id(),
                            "recipient_id": notice.recipient_id,
                            "device_id": device_id,
                            "source_id": notice.source_id,
                            "category": notice.kind.category,
                            "kind": notice.kind,
                            "ref_id": notice.ref_id,
                            "is_test": notice.is_test,
                            "counterpart_id": notice.counterpart_id,
                            "inbox_id": notice.inbox_id,
                            "matches": notice.matches,
                            "dedupe_key": notice.dedupe_key(device_id),
                            "status": DeliveryStatus.SENDING,
                            "attempts": 1,
                            "created_at": now,
                            "claimed_at": now,
                            "sending_since": now,
                        }
                        for notice, device_id in chunk
                    ]
                )
                .on_conflict_do_nothing(index_elements=["dedupe_key"])
                .returning(Delivery)
            )
            claimed += rows.all()
        return claimed

    async def stale(self, claimed_before: datetime, limit: int) -> Sequence[Delivery]:
        rows = await self._session.scalars(
            select(Delivery)
            .where(Delivery.status == DeliveryStatus.SENDING, Delivery.claimed_at <= claimed_before)
            .order_by(Delivery.claimed_at, Delivery.id)
            .limit(limit)
            .execution_options(populate_existing=True)
        )
        return rows.all()

    async def count_stuck(self, sending_before: datetime) -> int:
        count = await self._session.scalar(
            select(func.count()).where(
                Delivery.status == DeliveryStatus.SENDING, Delivery.sending_since <= sending_before
            )
        )
        return count or 0

    async def sent(self, after: uuid.UUID | None, limit: int) -> Sequence[Delivery]:
        """Deliveries that wait for a receipt, by id."""
        query = select(Delivery).where(Delivery.status == DeliveryStatus.SENT)
        if after is not None:
            query = query.where(Delivery.id > after)
        rows = await self._session.scalars(
            query.order_by(Delivery.id).limit(limit).execution_options(populate_existing=True)
        )
        return rows.all()

    async def give_up_on_receipts(self, sent_before: datetime) -> None:
        await self._session.execute(
            update(Delivery)
            .where(Delivery.status == DeliveryStatus.SENT, Delivery.sent_at <= sent_before)
            .values(status=DeliveryStatus.DELIVERED_UNCONFIRMED),
            execution_options={"synchronize_session": False},
        )

    async def count_by_outcome(
        self, since: datetime
    ) -> Sequence[tuple[Category, DeliveryStatus, int]]:
        rows = await self._session.execute(
            select(Delivery.category, Delivery.status, func.count())
            .where(Delivery.created_at > since)
            .group_by(Delivery.category, Delivery.status)
            .order_by(Delivery.category, Delivery.status)
        )
        return [(category, status, count) for category, status, count in rows]

    # --- retention, export and purge ----------------------------------------------------

    async def delete_older(self, before: datetime) -> None:
        for table in (Delivery, WaitingNotice, InboxItem):
            await self._session.execute(
                delete(table).where(table.created_at <= before),
                execution_options={"synchronize_session": False},
            )

    async def forget_devices(self, member_id: uuid.UUID) -> None:
        await self._session.execute(delete(Device).where(Device.user_id == member_id))

    async def erase_member(self, member_id: uuid.UUID) -> None:
        for owner in (Delivery.recipient_id, WaitingNotice.recipient_id, InboxItem.user_id):
            await self._session.execute(delete(owner.class_).where(owner == member_id))
        await self.forget_devices(member_id)

    async def all_inbox_of(self, member_id: uuid.UUID) -> Sequence[InboxItem]:
        rows = await self._session.scalars(
            select(InboxItem).where(InboxItem.user_id == member_id).order_by(InboxItem.created_at)
        )
        return rows.all()

    async def all_waiting_of(self, member_id: uuid.UUID) -> Sequence[WaitingNotice]:
        rows = await self._session.scalars(
            select(WaitingNotice)
            .where(WaitingNotice.recipient_id == member_id)
            .order_by(WaitingNotice.created_at)
        )
        return rows.all()

    async def all_deliveries_of(self, member_id: uuid.UUID) -> Sequence[Delivery]:
        rows = await self._session.scalars(
            select(Delivery).where(Delivery.recipient_id == member_id).order_by(Delivery.created_at)
        )
        return rows.all()
