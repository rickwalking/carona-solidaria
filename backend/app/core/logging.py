"""Structured JSON logs: request id and IDs only, never personal data."""

import json
import logging
import sys
import traceback
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

from app.core.scrub import scrub, scrub_text

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

_STANDARD_ATTRIBUTES = frozenset(vars(logging.makeLogRecord({}))) | {
    "message",
    "asctime",
    "taskName",
    "color_message",
}


def _describe_exception(exc: BaseException) -> list[dict[str, Any]]:
    """Types and stack of the exception chain.

    The exception message is left out on purpose: database and validation errors embed
    the offending values ("Key (phone)=(...) already exists").
    """
    chain: list[dict[str, Any]] = []
    current: BaseException | None = exc
    while current is not None and len(chain) < 5:
        chain.append(
            {
                "type": f"{type(current).__module__}.{type(current).__qualname__}",
                "stack": [
                    f"{frame.filename}:{frame.lineno} {frame.name}"
                    for frame in traceback.extract_tb(current.__traceback__)
                ],
            }
        )
        current = current.__cause__ or current.__context__
    return chain


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": scrub_text(record.getMessage()),
            "request_id": request_id_var.get(),
        }
        extra = {k: v for k, v in vars(record).items() if k not in _STANDARD_ATTRIBUTES}
        entry.update({k: v for k, v in scrub(extra).items() if k not in entry})
        if record.exc_info and record.exc_info[1] is not None:
            entry["exception"] = _describe_exception(record.exc_info[1])
        return json.dumps(entry, ensure_ascii=False, default=lambda value: scrub_text(str(value)))


def configure_logging(level: str) -> None:
    """Send every logger, uvicorn's included, through one JSON handler on stdout."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logging.root.handlers = [handler]
    logging.root.setLevel(level)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.propagate = True
    # The access line comes from RequestContextMiddleware. uvicorn's would write the raw
    # query string, which carries coordinates on nearby searches.
    logging.getLogger("uvicorn.access").disabled = True
