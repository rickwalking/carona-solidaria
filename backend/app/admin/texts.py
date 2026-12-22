"""The console's texts. Code and templates use keys; the words are in `texts.pt-BR.json`."""

import json
from pathlib import Path

LANGUAGE = "pt-BR"
_TEXTS: dict[str, str] = json.loads(
    (Path(__file__).parent / f"texts.{LANGUAGE}.json").read_text(encoding="utf-8")
)


def t(key: str) -> str:
    """The text for a key. A missing one is an error, so tests find it."""
    return _TEXTS[key]


def has_text(key: str) -> bool:
    return key in _TEXTS


def error_text(code: str) -> str:
    key = f"error.{code}"
    return _TEXTS[key] if key in _TEXTS else _TEXTS["error.other"]
