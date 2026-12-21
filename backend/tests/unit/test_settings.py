import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.settings import DevotionalPlacement, MigrationSettings, Settings
from tests.helpers.settings import make_settings

REPO = Path(__file__).resolve().parents[3]


@pytest.mark.parametrize(
    "field",
    ["church_name", "church_accent_color", "church_logo_url", "church_support_contact"],
)
def test_church_identity_has_no_default(field: str) -> None:
    assert Settings.model_fields[field].is_required()


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("church_name", "  "),
        ("church_accent_color", "green"),
        ("church_logo_url", "logo.png"),
        ("church_support_contact", "javascript:alert(1)"),
        ("min_supported_version_ios", "1.2"),
        ("church_devotional", [{"text": "a", "reference": "b", "placement": "footer"}]),
        ("database_url", "sqlite:///x"),
    ],
)
def test_invalid_values_are_rejected(field: str, value: object) -> None:
    with pytest.raises(ValidationError, match=field):
        make_settings(**{field: value})


def test_errors_do_not_echo_credentials() -> None:
    with pytest.raises(ValidationError) as error:
        make_settings(database_url="postgresql://app:hunter2@db/carona")
    assert "hunter2" not in str(error.value)


def test_environment_is_read_and_empty_values_are_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    verse = '[{"text": "Texto", "reference": "Sl 1", "placement": "confirmation"}]'
    monkeypatch.setenv("CHURCH_DEVOTIONAL", verse)
    monkeypatch.setenv("STORE_URL_IOS", "")
    settings = make_settings()
    assert settings.church_devotional[0].placement is DevotionalPlacement.CONFIRMATION
    assert settings.store_url_ios is None


def test_every_variable_is_documented() -> None:
    documented = set(re.findall(r"\b[A-Z][A-Z_]+\b", (REPO / ".env.example").read_text()))
    fields = {**Settings.model_fields, **MigrationSettings.model_fields}
    assert {name.upper() for name in fields} <= documented
