import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.settings import (
    DevotionalPlacement,
    MigrationSettings,
    ProcessSettings,
    Settings,
    WorkerSettings,
)
from tests.helpers.settings import make_settings, make_worker_settings, production_worker_values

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
    documented = set(re.findall(r"\b[A-Z][A-Z0-9_]+\b", (REPO / ".env.example").read_text()))
    fields = {
        **Settings.model_fields,
        **WorkerSettings.model_fields,
        **MigrationSettings.model_fields,
    }
    assert {name.upper() for name in fields} <= documented


def test_production_requires_signing_keys() -> None:
    with pytest.raises(ValidationError, match="jwt_signing_keys is required"):
        make_settings(environment="production")
    make_settings(environment="production", jwt_signing_keys={"k1": "x" * 32})


def test_production_worker_needs_the_offsite_purge_ledger() -> None:
    complete = production_worker_values()
    make_worker_settings(**complete)
    without_ledger = {k: v for k, v in complete.items() if not k.startswith("purge_ledger")}
    with pytest.raises(ValidationError, match="purge_ledger_s3_"):
        make_worker_settings(**without_ledger, purge_ledger_dir="/srv/ledger")
    with pytest.raises(ValidationError, match="must use https"):
        make_worker_settings(**complete | {"purge_ledger_s3_endpoint": "http://s3.test"})
    with pytest.raises(ValidationError, match="subject_hash_pepper is required"):
        make_worker_settings(**complete | {"subject_hash_pepper": None})


@pytest.mark.parametrize(
    "missing", [name for name in production_worker_values() if name.startswith("purge_ledger")]
)
def test_purge_ledger_settings_go_together(missing: str) -> None:
    incomplete = production_worker_values() | {"environment": "test", missing: None}
    with pytest.raises(ValidationError, match="must be set together"):
        make_worker_settings(**incomplete)


def test_api_settings_hold_none_of_the_purge_secrets() -> None:
    only_worker = set(WorkerSettings.model_fields) - set(Settings.model_fields)
    assert {"subject_hash_pepper", "purge_ledger_s3_secret_access_key"} <= only_worker


def test_worker_settings_hold_none_of_the_api_secrets() -> None:
    assert not {"jwt_signing_keys", "church_name"} & set(WorkerSettings.model_fields)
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


@pytest.mark.parametrize(
    ("values", "message"),
    [
        ({"google_web_client_secret": "x"}, "needs google_web_client_id"),
        ({"apple_services_id": "x"}, "needs the apple_"),
        ({"admin_base_url": "https://api.test"}, "must end in /admin"),
        ({"admin_base_url": "https://api.test/admin?x=1"}, "must end in /admin"),
        (
            {
                "admin_base_url": "http://api.test/admin",
                "environment": "production",
                "jwt_signing_keys": {"k1": "x" * 32},
            },
            "must use https",
        ),
    ],
)
def test_admin_console_settings(values: dict[str, object], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        make_settings(**values)
    make_settings(admin_base_url="http://localhost:8000/admin")
