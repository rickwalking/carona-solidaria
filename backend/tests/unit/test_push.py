"""The Expo client against a fake server, and the texts. Nothing leaves the process."""

import json
import re
from collections.abc import Callable
from datetime import datetime
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.core.push import (
    MAX_MESSAGES,
    MAX_RECEIPTS,
    TIMEOUT,
    TIMEOUT_SECONDS,
    Accepted,
    Channel,
    Delivered,
    ExpoPushClient,
    NotSent,
    PushMessage,
    PushUnavailableError,
    Refused,
    Unknown,
    build_push_client,
)
from app.modules.notifications.models import Category, Notice, NoticeKind, RefType, is_quiet
from app.modules.notifications.service import write_push
from app.shared.ids import new_id
from tests.helpers.settings import make_worker_settings

type Server = Callable[[httpx.Request], httpx.Response]


def client(server: Server) -> ExpoPushClient:
    http = httpx.AsyncClient(transport=httpx.MockTransport(server))
    return ExpoPushClient(http, SecretStr("access"))


def message(name: str = "a") -> PushMessage:
    return PushMessage(
        f"ExponentPushToken[{name}]", "T", "B", {"ref_id": "1"}, "key", Channel.RIDES
    )


def tickets(*items: Any) -> Server:
    return lambda _request: httpx.Response(200, json={"data": list(items)})


async def test_a_message_reaches_expo_as_documented() -> None:
    seen: list[httpx.Request] = []

    def server(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": [{"status": "ok", "id": "t-1"}]})

    assert await client(server).send([message()]) == [Accepted("t-1")]
    (request,) = seen
    assert str(request.url) == "https://exp.host/--/api/v2/push/send"
    assert request.headers["authorization"] == "Bearer access"
    assert json.loads(request.content) == [
        {
            "to": "ExponentPushToken[a]",
            "title": "T",
            "body": "B",
            "data": {"ref_id": "1"},
            "collapseId": "key",
            "tag": "key",
            "channelId": "caronas",
            "priority": "high",
            "sound": "default",
            "ttl": 86400,
        }
    ]


async def test_tickets_are_read_one_by_one_and_only_codes_are_kept() -> None:
    error = {"status": "error", "message": "ExponentPushToken[a] is not registered"}
    server = tickets(
        {"status": "ok", "id": "t-1"},
        error | {"details": {"error": "DeviceNotRegistered"}},
        error,
        error | {"details": {"error": "ExponentPushToken[a] is wrong"}},
        {"status": "ok"},
        "nonsense",
    )
    assert await client(server).send([message()] * 6) == [
        Accepted("t-1"),
        Refused("DeviceNotRegistered"),
        Refused("unknown"),
        Refused("unknown"),
        Unknown(),
        Unknown(),
    ]


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(408),
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json=[]),
        httpx.Response(200, json={"data": []}),
    ],
)
async def test_an_unusable_answer_leaves_the_outcome_unknown(response: httpx.Response) -> None:
    assert await client(lambda _request: response).send([message()]) == [Unknown()]


async def test_a_lost_connection_leaves_the_outcome_unknown() -> None:
    def server(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("late", request=request)

    assert await client(server).send([message(), message("b")]) == [Unknown(), Unknown()]


@pytest.mark.parametrize("error", [httpx.ConnectError, httpx.ConnectTimeout])
async def test_what_never_reached_expo_is_known_not_to_be_sent(
    error: type[httpx.TransportError],
) -> None:
    def server(request: httpx.Request) -> httpx.Response:
        assert request.extensions["timeout"] == TIMEOUT.as_dict()
        assert request.extensions["timeout"]["connect"] < TIMEOUT_SECONDS
        raise error("down", request=request)

    assert await client(server).send([message()]) == [NotSent()]
    busy = client(lambda _request: httpx.Response(429))
    assert await busy.send([message()]) == [NotSent()]


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [
        (401, {}, "UNAUTHORIZED"),
        (403, {}, "UNAUTHORIZED"),
        (400, {"errors": [{"code": "VALIDATION_ERROR"}]}, "VALIDATION_ERROR"),
        (413, {"errors": []}, "unknown"),
    ],
)
async def test_a_refused_request_sent_nothing(status: int, body: Any, code: str) -> None:
    server = client(lambda _request: httpx.Response(status, json=body))
    assert await server.send([message()]) == [Refused(code)]


async def test_one_foreign_token_does_not_hold_back_the_others() -> None:
    delivered: list[str] = []

    def server(request: httpx.Request) -> httpx.Response:
        names = [item["to"] for item in json.loads(request.content)]
        if "ExponentPushToken[foreign]" in names:
            error = {"code": "PUSH_TOO_MANY_EXPERIENCE_IDS"}
            return httpx.Response(400, json={"errors": [error]})
        delivered.extend(names)
        return httpx.Response(200, json={"data": [{"status": "ok", "id": n} for n in names]})

    names = ["a", "b", "foreign", "c", "d"]
    outcomes = await client(server).send([message(name) for name in names])
    assert outcomes[2] == Refused("PUSH_TOO_MANY_EXPERIENCE_IDS")
    assert [type(outcome) for outcome in outcomes].count(Accepted) == 4
    assert sorted(delivered) == [f"ExponentPushToken[{name}]" for name in "abcd"]


async def test_receipts() -> None:
    def server(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/getReceipts")
        assert json.loads(request.content) == {"ids": ["1", "2", "3", "4"]}
        gone = {"status": "error", "details": {"error": "DeviceNotRegistered"}}
        return httpx.Response(200, json={"data": {"1": {"status": "ok"}, "2": gone, "3": "x"}})

    assert await client(server).receipts(["1", "2", "3", "4"]) == {
        "1": Delivered(),
        "2": Refused("DeviceNotRegistered"),
    }


@pytest.mark.parametrize(
    "response", [httpx.Response(503), httpx.Response(401), httpx.Response(200, json={"data": []})]
)
async def test_receipts_outage(response: httpx.Response) -> None:
    with pytest.raises(PushUnavailableError):
        await client(lambda _request: response).receipts(["1"])


async def test_receipts_connection_error() -> None:
    def server(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(PushUnavailableError):
        await client(server).receipts(["1"])


async def test_limits_and_empty_requests() -> None:
    def server(_request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected")

    assert await client(server).send([]) == []
    assert await client(server).receipts([]) == {}
    with pytest.raises(ValueError, match="too many"):
        await client(server).send([message()] * (MAX_MESSAGES + 1))
    with pytest.raises(ValueError, match="too many"):
        await client(server).receipts(["1"] * (MAX_RECEIPTS + 1))


async def test_nothing_is_pushed_without_an_access_token() -> None:
    async with httpx.AsyncClient() as http:
        assert build_push_client(make_worker_settings(), http) is None
        values = {"expo_access_token": "x"}
        configured = make_worker_settings(**values)
        assert isinstance(build_push_client(configured, http), ExpoPushClient)


# --- texts and policies ------------------------------------------------------------------


def notice(kind: NoticeKind, matches: int = 1) -> Notice:
    return Notice(new_id(), new_id(), kind, new_id(), is_test=False, matches=matches)


@pytest.mark.parametrize("kind", NoticeKind)
@pytest.mark.parametrize("matches", [1, 3])
def test_every_push_is_generic_text_and_opaque_ids(kind: NoticeKind, matches: int) -> None:
    about = notice(kind, matches)
    push = write_push(about, "token", "key")
    assert push.title
    assert push.body
    # The only thing that ever varies is the number of rides in a digest.
    numbers = re.findall(r"\d+", push.title + push.body)
    is_digest = matches > 1 and kind.category is Category.DISCOVERY
    allowed = ["3"] if is_digest else (["7"] if kind is NoticeKind.ACCOUNT_EXPIRING else [])
    assert numbers == allowed
    assert "$" not in push.title + push.body
    assert push.data == {
        "ref_type": kind.ref_type,
        "ref_id": str(about.ref_id),
        "inbox_id": None,
    }
    is_own = kind.category is Category.TRANSACTIONAL
    assert push.channel is (Channel.RIDES if is_own else Channel.NEWS)


def test_discovery_opens_the_event_and_not_the_ride() -> None:
    assert NoticeKind.OFFERS_NEARBY.ref_type is RefType.EVENT
    assert NoticeKind.REQUESTS_NEARBY.ref_type is RefType.EVENT


def test_the_dedupe_key_fits_apple_and_tells_devices_apart() -> None:
    about, one, other = notice(NoticeKind.SEAT_REQUESTED), new_id(), new_id()
    assert about.dedupe_key(one) == about.dedupe_key(one)
    assert len(about.dedupe_key(one).encode()) <= 64
    assert about.dedupe_key(one) != about.dedupe_key(other)
    assert about.dedupe_key(one) != notice(NoticeKind.SEAT_REQUESTED).dedupe_key(one)


@pytest.mark.parametrize(
    ("utc", "quiet"),
    [("00:59", False), ("01:00", True), ("09:59", True), ("10:00", False), ("18:00", False)],
)
def test_quiet_hours_are_22_to_7_in_sao_paulo(utc: str, quiet: bool) -> None:
    assert is_quiet(datetime.fromisoformat(f"2026-12-21T{utc}:00+00:00")) is quiet
