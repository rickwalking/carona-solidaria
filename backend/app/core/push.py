"""Push notifications through the Expo push service (ADR 0008).

The client reports what is known about each message and never decides about a retry: that is
the job of the delivery state machine in Notifications. Expo's answers can quote the push
token, so only their error codes leave this module.
"""

import asyncio
import logging
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import timedelta
from enum import StrEnum
from http import HTTPStatus
from typing import Any, Protocol

import httpx
from pydantic import SecretStr

from app.core.settings import WorkerSettings

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push"
# Limits of the service, per request.
MAX_MESSAGES = 100
MAX_RECEIPTS = 1000
TIMEOUT_SECONDS = 15
# Connecting gives up first, because then it is certain that nothing was sent.
TIMEOUT = httpx.Timeout(TIMEOUT_SECONDS, connect=5)
# How long Expo, Apple and Google may keep trying to reach a device that is offline.
TTL = timedelta(hours=24)

DEVICE_NOT_REGISTERED = "DeviceNotRegistered"
MESSAGE_RATE_EXCEEDED = "MessageRateExceeded"
UNAUTHORIZED = "UNAUTHORIZED"
# Wrong credentials: every push fails until somebody corrects them.
MISCONFIGURED = frozenset({UNAUTHORIZED, "InvalidCredentials", "MismatchSenderId"})


class Channel(StrEnum):
    """Android notification channels. The app creates them (CS-020)."""

    RIDES = "caronas"
    NEWS = "novidades"


@dataclass(frozen=True, slots=True)
class PushMessage:
    token: str
    title: str
    body: str
    # Opaque ids for the deep link. Never personal data: lock screens show pushes.
    data: Mapping[str, str | None]
    # Two messages with the same one show up once on the device, where that is supported.
    collapse_id: str
    channel: Channel
    ttl_seconds: int = int(TTL.total_seconds())

    def to_json(self) -> dict[str, Any]:
        return {
            "to": self.token,
            "title": self.title,
            "body": self.body,
            "data": dict(self.data),
            "collapseId": self.collapse_id,  # iOS, and Android while it is undelivered.
            "tag": self.collapse_id,  # Android, once it is on the screen.
            "channelId": self.channel.value,
            "priority": "high" if self.channel is Channel.RIDES else "normal",
            "sound": "default",
            "ttl": self.ttl_seconds,
        }


@dataclass(frozen=True, slots=True)
class Accepted:
    """Expo took the message. Its receipt tells later whether Apple or Google did."""

    ticket_id: str


@dataclass(frozen=True, slots=True)
class Refused:
    """Certainly not sent, or not delivered."""

    error: str


@dataclass(frozen=True, slots=True)
class Unknown:
    """No usable answer. The message may be on its way."""


@dataclass(frozen=True, slots=True)
class NotSent:
    """Certainly not sent, and worth another try later: Expo is out of reach or too busy."""


@dataclass(frozen=True, slots=True)
class Delivered:
    """Apple or Google took the message."""


type Outcome = Accepted | Refused | Unknown | NotSent
type Receipt = Delivered | Refused


class PushUnavailableError(Exception):
    """The receipts could not be read."""


class PushClient(Protocol):
    async def send(self, messages: Sequence[PushMessage]) -> list[Outcome]:
        """One outcome per message, in order. At most `MAX_MESSAGES`."""
        ...

    async def receipts(self, ticket_ids: Sequence[str]) -> dict[str, Receipt]:
        """Those that exist already. At most `MAX_RECEIPTS`."""
        ...


def _error_code(value: Any) -> str:
    return value if isinstance(value, str) and re.fullmatch(r"\w{1,64}", value) else "unknown"


def _refused(item: Mapping[str, Any]) -> Refused:
    details = item.get("details")
    return Refused(_error_code(details.get("error") if isinstance(details, dict) else None))


def _read_ticket(ticket: Any) -> Outcome:
    if not isinstance(ticket, dict):
        return Unknown()
    ticket_id = ticket.get("id")
    if ticket.get("status") == "ok" and isinstance(ticket_id, str) and ticket_id:
        return Accepted(ticket_id)
    return _refused(ticket) if ticket.get("status") == "error" else Unknown()


class ExpoPushClient:
    def __init__(self, http: httpx.AsyncClient, access_token: SecretStr) -> None:
        self._http, self._access_token = http, access_token

    async def send(self, messages: Sequence[PushMessage]) -> list[Outcome]:
        if not messages:
            return []
        if len(messages) > MAX_MESSAGES:
            raise ValueError("too many messages for one request")
        try:
            response = await self._post("send", [message.to_json() for message in messages])
        except httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout:
            return [NotSent()] * len(messages)
        except httpx.HTTPError, TimeoutError:
            return [Unknown()] * len(messages)
        if response.status_code == HTTPStatus.BAD_REQUEST and len(messages) > 1:
            # Refused as a whole, for example because of one token of another Expo project.
            # Nothing was sent, so find it and let the others through.
            half = len(messages) // 2
            return [*await self.send(messages[:half]), *await self.send(messages[half:])]
        if response.status_code == HTTPStatus.TOO_MANY_REQUESTS:
            return [NotSent()] * len(messages)
        if response.status_code == HTTPStatus.REQUEST_TIMEOUT:
            return [Unknown()] * len(messages)
        if response.is_client_error:
            return [Refused(self._request_error(response))] * len(messages)
        tickets = self._data(response)
        if not isinstance(tickets, list) or len(tickets) != len(messages):
            return [Unknown()] * len(messages)
        return [_read_ticket(ticket) for ticket in tickets]

    async def receipts(self, ticket_ids: Sequence[str]) -> dict[str, Receipt]:
        if not ticket_ids:
            return {}
        if len(ticket_ids) > MAX_RECEIPTS:
            raise ValueError("too many receipts for one request")
        try:
            response = await self._post("getReceipts", {"ids": list(ticket_ids)})
        except (httpx.HTTPError, TimeoutError) as exc:
            raise PushUnavailableError from exc
        found = self._data(response)
        if not isinstance(found, dict):
            raise PushUnavailableError
        return {
            ticket_id: Delivered() if receipt["status"] == "ok" else _refused(receipt)
            for ticket_id, receipt in found.items()
            if isinstance(receipt, dict) and receipt.get("status") in ("ok", "error")
        }

    async def _post(self, path: str, body: Any) -> httpx.Response:
        headers = {"Authorization": f"Bearer {self._access_token.get_secret_value()}"}
        async with asyncio.timeout(TIMEOUT_SECONDS):
            return await self._http.post(
                f"{EXPO_PUSH_URL}/{path}", json=body, headers=headers, timeout=TIMEOUT
            )

    @staticmethod
    def _data(response: httpx.Response) -> Any:
        """The `data` of a successful answer, else None."""
        body = _json(response) if response.status_code == HTTPStatus.OK else None
        return body.get("data") if isinstance(body, dict) else None

    @staticmethod
    def _request_error(response: httpx.Response) -> str:
        if response.status_code in (HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN):
            return UNAUTHORIZED
        body = _json(response)
        errors = body.get("errors") if isinstance(body, dict) else None
        first = errors[0] if isinstance(errors, list) and errors else None
        return _error_code(first.get("code") if isinstance(first, dict) else None)


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def build_push_client(settings: WorkerSettings, http: httpx.AsyncClient) -> PushClient | None:
    """None without an access token: nothing is pushed then, and the inbox still works."""
    token = settings.expo_access_token
    if token is None:
        logger.warning("pushes are off: there is no access token")
        return None
    return ExpoPushClient(http, token)
