"""Sentry with personal data kept out (ADR 0009)."""

from typing import Any, cast

import sentry_sdk
from sentry_sdk.types import Event, Hint

from app.core.scrub import scrub
from app.core.settings import ProcessSettings

_REQUEST_FIELDS = ("method",)


def before_send(event: Event, _hint: Hint) -> Event:
    """Scrub an event right before it leaves the process.

    The request is reduced to its method: the route template is already in `transaction`,
    while the URL, query string, headers, cookies and body can all carry personal data.
    """
    data = cast("dict[str, Any]", scrub(event))
    request = data.get("request")
    if isinstance(request, dict):
        data["request"] = {k: request[k] for k in _REQUEST_FIELDS if k in request}
    # Database and validation errors embed the offending values, names included. The type and
    # the stack stay.
    exception = data.get("exception")
    if isinstance(exception, dict):
        for item in exception.get("values") or ():
            item["value"] = ""
    user = data.pop("user", None)
    if isinstance(user, dict) and "id" in user:
        data["user"] = {"id": user["id"]}
    return cast("Event", data)


def init_sentry(settings: ProcessSettings) -> None:
    if settings.sentry_dsn is None:
        return
    # Stay on sentry-sdk 2.x: 3.x removed `send_default_pii` and collects user info, bodies
    # and frame variables unless each one is switched off in `data_collection`.
    sentry_sdk.init(
        dsn=str(settings.sentry_dsn),
        environment=settings.environment,
        release=settings.release,
        send_default_pii=False,
        include_local_variables=False,
        max_request_body_size="never",
        max_breadcrumbs=0,
        before_send=before_send,
        # Errors only. A transaction would not go through `before_send`.
        traces_sample_rate=None,
    )
