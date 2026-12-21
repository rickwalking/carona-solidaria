"""Messages: the payload schema, recording and publishing."""

import uuid
from datetime import datetime
from enum import Enum, IntEnum
from typing import Any

import pytest
from pydantic import ValidationError, create_model
from sqlalchemy.orm import DeclarativeBase

from app.shared.events import DomainEvent, Job, Message, RecordsEvents
from app.shared.geo import GeoPoint
from app.shared.orm import UUIDPrimaryKey
from app.shared.queues import Queue
from tests.helpers.messages import DoSomething, Reason, SomethingHappened


class Color(Enum):
    RED = "red"


class Level(IntEnum):
    LOW = 1


@pytest.mark.parametrize(
    "annotation",
    [
        str,
        int,
        float,
        bool,
        datetime,
        bytes,
        Any,
        GeoPoint,
        Color,
        Level,
        list[uuid.UUID],
        dict[str, uuid.UUID],
        str | None,
        uuid.UUID | str,
        uuid.UUID | Reason,
        None,
    ],
)
@pytest.mark.parametrize("base", [DomainEvent, Job])
def test_other_field_types_cannot_be_declared(base: type[Message], annotation: Any) -> None:
    with pytest.raises(TypeError, match=r"Planted\.field: only"):
        create_model("Planted", __base__=base, field=(annotation, ...))


@pytest.mark.parametrize("annotation", [uuid.UUID, Reason, uuid.UUID | None, Reason | None])
def test_ids_and_enums_can_be_declared(annotation: Any) -> None:
    create_model("Planted", __base__=DomainEvent, field=(annotation, ...))


def test_queue_format() -> None:
    event = SomethingHappened(thing_id=uuid.uuid7(), reason=Reason.WEATHER)
    assert event.to_queue() == {
        "type": "SomethingHappened",
        "data": {
            "event_id": str(event.event_id),
            "thing_id": str(event.thing_id),
            "reason": "weather",
        },
    }
    assert SomethingHappened.model_validate(event.to_queue()["data"]) == event
    assert (SomethingHappened.queue, DoSomething.queue) == (Queue.DOMAIN_EVENTS, Queue.JOBS)


def test_values_that_skip_validation_are_refused() -> None:
    values: dict[str, Any] = {"event_id": uuid.uuid7(), "thing_id": "+5511912345678"}
    event = SomethingHappened.model_construct(**values)
    with pytest.raises(TypeError, match="str is not allowed"):
        event.to_queue()


def test_unknown_fields_are_refused_without_echoing_them() -> None:
    with pytest.raises(ValidationError) as error:
        SomethingHappened.model_validate({"thing_id": str(uuid.uuid7()), "phone": "912345678"})
    assert "912345678" not in str(error.value)


class _LocalBase(DeclarativeBase):
    """Its own metadata, so the test table never reaches `Base.metadata`."""


class Thing(RecordsEvents, UUIDPrimaryKey, _LocalBase):
    __tablename__ = "planted_things"


def test_aggregate_events_are_pulled_once() -> None:
    thing = Thing(id=uuid.uuid7())
    assert thing.pull_events() == []
    first, second = (SomethingHappened(thing_id=thing.id) for _ in range(2))
    thing.record_event(first)
    thing.record_event(second)
    assert thing.pull_events() == [first, second]
    assert thing.pull_events() == []
