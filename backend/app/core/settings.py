"""Settings read from the environment. Every variable is documented in `.env.example`."""

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import (
    AnyUrl,
    BaseModel,
    HttpUrl,
    PostgresDsn,
    StringConstraints,
    UrlConstraints,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
AppVersion = Annotated[str, StringConstraints(pattern=r"^\d+\.\d+\.\d+$")]
HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9A-Fa-f]{6}$")]
AsyncpgDsn = Annotated[PostgresDsn, UrlConstraints(allowed_schemes=["postgresql+asyncpg"])]
# A link the app can open as is: a mailbox, a phone or a page (for example wa.me).
ContactUrl = Annotated[AnyUrl, UrlConstraints(allowed_schemes=["mailto", "tel", "https"])]


class DevotionalPlacement(StrEnum):
    EMPTY_STATE = "empty_state"
    CONFIRMATION = "confirmation"


class DevotionalVerse(BaseModel):
    """A curated verse and the kind of screen that shows it."""

    text: NonBlank
    reference: NonBlank
    placement: DevotionalPlacement


class _EnvSettings(BaseSettings):
    # Errors must not echo the rejected value: it could be a DSN with a password.
    model_config = SettingsConfigDict(
        env_ignore_empty=True, extra="ignore", frozen=True, hide_input_in_errors=True
    )


class Settings(_EnvSettings):
    """API and worker settings. Church identity has no default (CLAUDE.md rule 12)."""

    environment: Literal["local", "test", "production"]
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    release: str | None = None
    # The application role: DML only, no DDL.
    database_url: AsyncpgDsn
    sentry_dsn: HttpUrl | None = None

    church_name: NonBlank
    church_accent_color: HexColor
    church_logo_url: HttpUrl
    church_support_contact: ContactUrl
    church_approval_time_text: NonBlank | None = None
    church_devotional: tuple[DevotionalVerse, ...] = ()

    min_supported_version_ios: AppVersion
    min_supported_version_android: AppVersion
    # Unset until the app is published in each store.
    store_url_ios: HttpUrl | None = None
    store_url_android: HttpUrl | None = None


class MigrationSettings(_EnvSettings):
    """Read only by Alembic: the API and the worker never see the owner credentials."""

    migration_database_url: AsyncpgDsn
