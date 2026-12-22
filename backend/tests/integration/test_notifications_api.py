"""Devices, inbox and preferences over HTTP."""

import uuid
from typing import Any

import pytest

from app.modules.membership.models import Member
from app.modules.notifications.models import MAX_DEVICES, InboxItem, NoticeKind
from app.shared.ids import new_id
from tests.helpers.notices import MINUTE, Notices
from tests.helpers.rides import Rides, problem

DEVICES, INBOX, PREFERENCES = "/me/devices", "/me/inbox", "/me/notification-preferences"
PHONE = {"expo_push_token": "ExponentPushToken[abc-DEF_1]", "platform": "ios"}
DAYS_90 = 90 * 24 * 60 * MINUTE


@pytest.fixture
async def notices(rides: Rides) -> Notices:
    return Notices(rides, rides.clock)


async def owners(rides: Rides) -> dict[str, uuid.UUID]:
    rows = await rides.scalar(
        "SELECT coalesce(json_object_agg(expo_push_token, user_id), '{}') FROM device_tokens"
    )
    return {token: uuid.UUID(owner) for token, owner in rows.items()}


async def test_a_device_belongs_to_whoever_used_it_last(rides: Rides) -> None:
    ana, bia = await rides.member(), await rides.member()
    token = PHONE["expo_push_token"]
    for member in (ana, ana, bia):
        assert (await rides.send("POST", DEVICES, member, PHONE)).status_code == 204
        assert await owners(rides) == {token: member.id}
    body = {"expo_push_token": token}
    # The late sign-out of the first owner does not silence the second.
    assert (await rides.send("DELETE", DEVICES, ana, body)).status_code == 204
    assert await owners(rides) == {token: bia.id}
    for _ in range(2):
        assert (await rides.send("DELETE", DEVICES, bia, body)).status_code == 204
        assert await owners(rides) == {}


async def test_only_the_newest_devices_are_kept(rides: Rides) -> None:
    ana = await rides.member()
    for number in range(MAX_DEVICES + 2):
        rides.clock.advance(MINUTE)
        body = PHONE | {"expo_push_token": f"ExpoPushToken[{number}]"}
        assert (await rides.send("POST", DEVICES, ana, body)).status_code == 204
    kept = {f"ExpoPushToken[{number}]" for number in range(2, MAX_DEVICES + 2)}
    assert set(await owners(rides)) == kept


@pytest.mark.parametrize(
    "change",
    [
        {"expo_push_token": "abc"},
        {"expo_push_token": "ExponentPushToken[]"},
        {"expo_push_token": "ExponentPushToken[a]\nx"},
        {"expo_push_token": f"ExponentPushToken[{'a' * 200}]"},
        {"platform": "web"},
    ],
)
async def test_invalid_device(rides: Rides, change: dict[str, str]) -> None:
    answer = await rides.send("POST", DEVICES, await rides.member(), PHONE | change)
    assert problem(answer) == (422, "validation-error")
    assert change.get("expo_push_token", "web") not in answer.text


async def test_who_waits_for_approval_has_devices_and_preferences_but_no_inbox(
    rides: Rides, notices: Notices
) -> None:
    ana = await rides.member()
    await notices.change(ana, status="pending")
    assert (await rides.send("POST", DEVICES, ana, PHONE)).status_code == 204
    assert (await rides.send("GET", PREFERENCES, ana)).status_code == 200
    assert problem(await rides.send("GET", INBOX, ana)) == (403, "member-not-approved")
    answer = await rides.send("POST", f"{INBOX}/read", ana, {"all": True})
    assert problem(answer) == (403, "member-not-approved")


async def test_preferences(rides: Rides) -> None:
    ana = await rides.member()
    everything = {"discovery": True, "announcements": True}
    assert (await rides.send("GET", PREFERENCES, ana)).json() == everything
    answer = await rides.send("PATCH", PREFERENCES, ana, {"discovery": False})
    changed = everything | {"discovery": False}
    assert answer.json() == changed
    assert (await rides.send("GET", PREFERENCES, ana)).json() == changed
    assert (await rides.send("GET", "/me/export", ana)).json()["notification_preferences"] == (
        changed
    )
    assert (await rides.send("GET", PREFERENCES, await rides.member())).json() == everything


# --- inbox -------------------------------------------------------------------------------


async def fill(rides: Rides, member: Member, count: int) -> list[str]:
    """The oldest first. Pairs of them were created at the same time."""
    items = [
        InboxItem(
            id=new_id(),
            user_id=member.id,
            source_id=new_id(),
            kind=NoticeKind.SEAT_REQUESTED,
            ref_id=new_id(),
            created_at=rides.clock.now() + (number // 2) * MINUTE,
        )
        for number in range(count)
    ]
    await rides.add(*items)
    return [str(item.id) for item in items]


async def test_inbox_pages_and_unread_count(rides: Rides) -> None:
    ana, bia = await rides.member(), await rides.member()
    ids = await fill(rides, ana, 5)
    await fill(rides, bia, 1)
    seen: list[str] = []
    params: dict[str, Any] = {"limit": 2}
    for size in (2, 2, 1):
        page = (await rides.send("GET", INBOX, ana, **params)).json()
        assert (len(page["items"]), page["unread_count"]) == (size, 5)
        seen += [item["id"] for item in page["items"]]
        params["cursor"] = page["next_cursor"]
    assert params["cursor"] is None
    assert seen == ids[::-1]
    item = page["items"][0]
    assert (item["kind"], item["ref_type"], item["read_at"]) == ("seat_requested", "booking", None)
    assert set(item) == {"id", "kind", "ref_type", "ref_id", "created_at", "read_at"}
    answer = await rides.send("GET", INBOX, ana, cursor="nonsense")
    assert problem(answer) == (422, "invalid-cursor")


async def test_mark_read(rides: Rides) -> None:
    ana, bia = await rides.member(), await rides.member()
    ids, others = await fill(rides, ana, 3), await fill(rides, bia, 1)
    path = f"{INBOX}/read"
    body = {"ids": [ids[0], others[0], str(new_id())]}
    assert (await rides.send("POST", path, ana, body)).json() == {"unread_count": 2}
    first = (await rides.send("GET", INBOX, ana)).json()["items"][-1]["read_at"]
    assert first is not None
    rides.clock.advance(MINUTE)
    assert (await rides.send("POST", path, ana, {"all": True})).json() == {"unread_count": 0}
    items = (await rides.send("GET", INBOX, ana)).json()["items"]
    assert items[-1]["read_at"] == first, "the first time counts"
    assert (await rides.send("GET", INBOX, bia)).json()["unread_count"] == 1


async def test_a_repeated_mark_read_gets_the_same_answer(rides: Rides) -> None:
    ana = await rides.member()
    await fill(rides, ana, 1)
    first = await rides.send("POST", f"{INBOX}/read", ana, {"all": True}, key="key-1")
    await fill(rides, ana, 1)
    again = await rides.send("POST", f"{INBOX}/read", ana, {"all": True}, key="key-1")
    assert first.json() == again.json() == {"unread_count": 0}
    assert (await rides.send("GET", INBOX, ana)).json()["unread_count"] == 1


@pytest.mark.parametrize("body", [{}, {"ids": []}, {"ids": [str(uuid.uuid7())], "all": True}])
async def test_invalid_mark_read(rides: Rides, body: dict[str, Any]) -> None:
    answer = await rides.send("POST", f"{INBOX}/read", await rides.member(), body)
    assert problem(answer) == (422, "validation-error")


async def test_old_items_are_not_shown(rides: Rides) -> None:
    """Even if the daily clean-up has not run yet."""
    ana = await rides.member()
    await fill(rides, ana, 1)
    rides.clock.advance(DAYS_90 - MINUTE)
    assert (await rides.send("GET", INBOX, ana)).json()["unread_count"] == 1
    rides.clock.advance(MINUTE)
    page = (await rides.send("GET", INBOX, ana)).json()
    assert (page["items"], page["unread_count"]) == ([], 0)
