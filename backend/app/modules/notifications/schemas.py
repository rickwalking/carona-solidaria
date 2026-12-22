"""Notifications API DTOs."""

import uuid
from datetime import datetime
from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.core.pagination import Page
from app.modules.notifications.models import (
    Category,
    DeliveryStatus,
    NoticeKind,
    Platform,
    RefType,
)

ExpoPushToken = Annotated[
    str,
    StringConstraints(max_length=200, pattern=r"^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$"),
]


class DeviceRemoval(BaseModel):
    """In the body and not in the URL: access logs keep URLs."""

    expo_push_token: ExpoPushToken


class DeviceCreate(DeviceRemoval):
    platform: Platform


class _FromRow(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class InboxItemRead(_FromRow):
    """The app writes the text from `kind`, and opens the screen of `ref_type` and `ref_id`."""

    id: uuid.UUID
    kind: NoticeKind
    ref_type: RefType
    ref_id: uuid.UUID
    created_at: datetime
    read_at: datetime | None


class InboxPage(Page[InboxItemRead]):
    """The newest first, for 90 days."""

    unread_count: int = Field(description="In the whole inbox, not only on this page.")


class InboxRead(BaseModel):
    """Either some items or all of them."""

    ids: Annotated[list[uuid.UUID], Field(min_length=1, max_length=100)] | None = None
    all: bool = False

    @model_validator(mode="after")
    def _check_one(self) -> Self:
        if (self.ids is None) is not self.all:
            raise ValueError("send either ids or all")
        return self


class InboxUnread(BaseModel):
    unread_count: int


class DeviceExport(_FromRow):
    """Without the push token, which is a credential."""

    platform: Platform
    last_seen_at: datetime


class InboxItemExport(InboxItemRead):
    pass


class WaitingExport(_FromRow):
    kind: NoticeKind
    ref_id: uuid.UUID
    created_at: datetime
    closed_at: datetime | None


class DeliveryExport(_FromRow):
    kind: NoticeKind
    category: Category
    ref_id: uuid.UUID
    status: DeliveryStatus
    created_at: datetime
    sent_at: datetime | None


class NotificationsExport(BaseModel):
    devices: list[DeviceExport]
    inbox: list[InboxItemExport]
    waiting: list[WaitingExport]
    pushes: list[DeliveryExport]
