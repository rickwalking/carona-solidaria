"""Removes personal data from log records and Sentry events (ADR 0009).

A safety net behind the real rule: log IDs only. It redacts phones, emails, coordinates
and tokens by pattern, and anything stored under a sensitive key. UUIDs and timestamps
are recognized first and kept, because their digits can look like a phone or coordinate.
"""

import re
from collections.abc import Mapping
from typing import Any

REDACTED = "[redacted]"

_KEEP = (
    r"(?<![0-9A-Fa-f])[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f])"
    r"|\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?"
)
_SECRETS = (
    # Tokens: JWTs, Expo push tokens, authorization values, URL credentials, key=value.
    r"\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?"
    r"|\bExpo(?:nent)?PushToken\[[^\]]*\]"
    r"|\b(?:Bearer|Basic)\s+[\w.~+/=-]+"
    r"|(?<=://)[^\s/@]+@"
    r"|\b[\w-]*(?:token|secret|password|api_?key)\b[\"']?\s*[=:]\s*[\"']?[^\s\"'&,;<>]+"
    # Emails.
    r"|[\w.+%-]+@[\w-]+(?:\.[\w-]+)+"
    # Coordinates: WKT, EWKB hex, lat/lng pairs written as key=value, bare pairs, and any
    # decimal precise enough to be a position.
    r"|\bPOINT\s*Z?\s*\([^)]*\)"
    r"|\b01010000[0-9A-F]{34,}\b"
    r"|\b(?:\w+_)?(?:lat|lng|lon|latitude|longitude)\b[\"']?[\s=:]+[\"']?-?\d+(?:\.\d+)?"
    r"|(?<![\w.])-?\d{1,3}\.\d+(?:\s*[,;]\s*|\s+)-?\d{1,3}\.\d+(?![\w.])"
    r"|(?<![\w.])-?\d{1,3}\.\d{4,}(?![\w.])"
    # Phones: international, then Brazilian with area code, then a bare mobile number.
    r"|(?<!\w)\+\d[\d\s().-]{6,17}\d(?!\w)"
    r"|(?<![\w-])\(?\d{2}\)?[\s.-]?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}(?![\w-])"
    r"|(?<![\w-])9[\s.-]?\d{4}[\s.-]?\d{4}(?![\w-])"
    r"|(?<![\w-])55\d{10,11}(?![\w-])"
)
_PATTERN = re.compile(f"(?P<keep>{_KEEP})|(?:{_SECRETS})", re.IGNORECASE)

_SENSITIVE_WORDS = frozenset(
    {
        "phone", "telephone", "mobile", "email", "mail",
        "lat", "lng", "lon", "latitude", "longitude", "coordinates", "coords", "point",
        "token", "authorization", "cookie", "cookies", "password", "secret", "dsn",
    }
)  # fmt: skip
_SENSITIVE_KEYS = frozenset(
    {
        "first_name", "last_name", "full_name", "member_name", "driver_name",
        "passenger_name", "birth_date", "api_key", "apikey", "set_cookie",
    }
)  # fmt: skip


def scrub_text(text: str) -> str:
    return _PATTERN.sub(lambda match: match["keep"] or REDACTED, text)


def is_sensitive_key(key: str) -> bool:
    snake = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", key).lower().replace("-", "_")
    return snake in _SENSITIVE_KEYS or not _SENSITIVE_WORDS.isdisjoint(snake.split("_"))


def _is_position(value: list[Any] | tuple[Any, ...]) -> bool:
    return (
        len(value) == 2
        and all(isinstance(item, float) for item in value)
        and all(abs(item) <= 180 for item in value)
    )


def scrub(value: Any) -> Any:
    """Return a copy of a JSON-like value with the personal data redacted."""
    if isinstance(value, str):
        return scrub_text(value)
    if isinstance(value, Mapping):
        return {
            scrub(key): REDACTED
            if isinstance(key, str) and is_sensitive_key(key) and item is not None
            else scrub(item)
            for key, item in value.items()
        }
    if isinstance(value, list | tuple):
        return REDACTED if _is_position(value) else [scrub(item) for item in value]
    if isinstance(value, int) and not isinstance(value, bool):
        return value if scrub_text(str(value)) == str(value) else REDACTED  # a phone
    if isinstance(value, float) and abs(value) <= 180:
        return value if scrub_text(str(value)) == str(value) else REDACTED  # a coordinate
    return value
