"""Settings for tests: complete, explicit and independent of the environment."""

from typing import Any

from app.core.settings import Settings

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
