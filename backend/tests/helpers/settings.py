"""Settings for tests: complete, explicit and independent of the environment."""

from typing import Any

from app.core.settings import Settings, WorkerSettings

# Nothing listens on port 1, so any accidental connection fails at once.
UNREACHABLE_URL = "postgresql+asyncpg://carona_app:db-credential@127.0.0.1:1/carona"


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "test",
        "database_url": UNREACHABLE_URL,
        "church_name": "Igreja de Teste",
        "church_accent_color": "#112233",
        "church_logo_url": "https://church.test/logo.png",
        "church_support_contact": "mailto:contato@church.test",
        "min_supported_version_ios": "1.2.0",
        "min_supported_version_android": "1.3.0",
    }
    return Settings(**(values | overrides))


def make_worker_settings(**overrides: Any) -> WorkerSettings:
    values: dict[str, Any] = {"environment": "test", "database_url": UNREACHABLE_URL}
    return WorkerSettings(**(values | overrides))


def production_worker_values() -> dict[str, Any]:
    """The least that the worker needs in production."""
    return {
        "environment": "production",
        "purge_ledger_s3_endpoint": "https://s3.test",
        "purge_ledger_s3_region": "eu-test",
        "purge_ledger_s3_bucket": "ledger",
        "purge_ledger_s3_access_key_id": "id",
        "purge_ledger_s3_secret_access_key": "x",
        "subject_hash_pepper": "p" * 32,
    }
