import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.settings import DevotionalPlacement, MigrationSettings, ProcessSettings, Settings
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


def test_production_requires_signing_keys() -> None:
    with pytest.raises(ValidationError, match="jwt_signing_keys is required"):
        make_settings(environment="production")
    make_settings(environment="production", jwt_signing_keys={"k1": "x" * 32})


def test_worker_settings_hold_none_of_the_api_secrets() -> None:
    # Exact on purpose: a new required field here can stop the worker from starting.
    assert set(ProcessSettings.model_fields) == {
        "environment",
        "log_level",
        "release",
        "database_url",
        "sentry_dsn",
    }


def test_short_signing_keys_are_rejected_without_echoing_them() -> None:
    with pytest.raises(ValidationError, match="jwt_signing_keys") as error:
        make_settings(jwt_signing_keys={"k1": "short-key"})
    assert "short-key" not in str(error.value)


def test_apple_settings_go_together() -> None:
    with pytest.raises(ValidationError, match="must be set together"):
        make_settings(apple_bundle_id="org.church.carona")


@pytest.mark.parametrize(
    "incomplete",
    [
        {"google_web_client_id": "web.test"},
        {"google_ios_client_id": "ios.test"},
        {"google_android_client_ids": ["android.test"]},
    ],
)
def test_google_settings_go_together(incomplete: dict[str, object]) -> None:
    with pytest.raises(ValidationError, match="google_web_client_id goes with"):
        make_settings(**incomplete)


def test_auth_settings_are_read_from_json(monkeypatch: pytest.MonkeyPatch) -> None:
    keys = {"new": "n" * 32, "old": "o" * 32}
    monkeypatch.setenv("JWT_SIGNING_KEYS", json.dumps(keys))
    monkeypatch.setenv("GOOGLE_WEB_CLIENT_ID", "web.test")
    monkeypatch.setenv("GOOGLE_ANDROID_CLIENT_IDS", '["a.test", "b.test"]')
    monkeypatch.setenv("CONSENT_VERSIONS", '{"terms": "2026-12"}')
    settings = make_settings()
    assert list(settings.jwt_signing_keys) == ["new", "old"]  # The first one signs.
    assert settings.google_android_client_ids == ("a.test", "b.test")
    assert settings.consent_versions.terms == "2026-12"
    assert settings.consent_versions.privacy == "1"
