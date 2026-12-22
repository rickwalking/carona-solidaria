"""Settings read from the environment. Every variable is documented in `.env.example`."""

import tempfile
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Literal, Self

from pydantic import (
    AnyUrl,
    BaseModel,
    Field,
    HttpUrl,
    PostgresDsn,
    SecretStr,
    StringConstraints,
    UrlConstraints,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
AppVersion = Annotated[str, StringConstraints(pattern=r"^\d+\.\d+\.\d+$")]
HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9A-Fa-f]{6}$")]
AsyncpgDsn = Annotated[PostgresDsn, UrlConstraints(allowed_schemes=["postgresql+asyncpg"])]
# A link the app can open as is: a mailbox, a phone or a page (for example wa.me).
ContactUrl = Annotated[AnyUrl, UrlConstraints(allowed_schemes=["mailto", "tel", "https"])]
# HS256 needs a key at least as long as its hash.
SigningKey = Annotated[SecretStr, Field(min_length=32)]
ConsentVersion = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)
]


class ConsentVersions(BaseModel):
    """Current version of each consent text. Members accept these exact versions."""

    terms: ConsentVersion = "1"
    privacy: ConsentVersion = "1"
    location: ConsentVersion = "1"
    church_membership: ConsentVersion = "1"
    analytics: ConsentVersion = "1"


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


class ProcessSettings(_EnvSettings):
    """What the API and the worker both need. The worker reads only these, so it starts
    without the API's secrets. Add a field here when a handler or a task needs it."""

    environment: Literal["local", "test", "production"]
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    release: str | None = None
    # The application role: DML only, no DDL.
    database_url: AsyncpgDsn
    sentry_dsn: HttpUrl | None = None


class AppleSettings(ProcessSettings):
    """Sign in with Apple: all of them or none. The API signs members in with them, and the
    worker revokes the stored tokens when an account is deleted."""

    apple_bundle_id: NonBlank | None = None
    apple_team_id: NonBlank | None = None
    apple_key_id: NonBlank | None = None
    apple_private_key: SecretStr | None = None
    # Fernet keys for the stored Apple refresh tokens. The first one encrypts.
    apple_token_encryption_keys: tuple[SecretStr, ...] = ()

    @model_validator(mode="after")
    def _check_apple(self) -> Self:
        apple = (
            self.apple_bundle_id,
            self.apple_team_id,
            self.apple_key_id,
            self.apple_private_key,
            self.apple_token_encryption_keys,
        )
        if any(apple) and not all(apple):
            raise ValueError("the apple_* settings must be set together")
        return self


class WorkerSettings(AppleSettings):
    """Settings of the worker and of `python -m app.cli`: the API never sees these secrets."""

    # Purge ledger (ADR 0009). The directory is for development and tests only.
    purge_ledger_dir: Path = Path(tempfile.gettempdir()) / "carona-purge-ledger"
    purge_ledger_s3_endpoint: HttpUrl | None = None
    purge_ledger_s3_region: NonBlank | None = None
    purge_ledger_s3_bucket: NonBlank | None = None
    purge_ledger_s3_access_key_id: SecretStr | None = None
    purge_ledger_s3_secret_access_key: SecretStr | None = None
    # Keys the hashes kept to recognize a returning reported member (sign-in compares them
    # from CS-010 on). Changing it voids them.
    subject_hash_pepper: SigningKey | None = None

    # Expo push service. Without it nothing is pushed: notices are in the inbox only.
    expo_access_token: Annotated[SecretStr, Field(min_length=1)] | None = None

    @model_validator(mode="after")
    def _check_purge(self) -> Self:
        bucket = (
            self.purge_ledger_s3_endpoint,
            self.purge_ledger_s3_region,
            self.purge_ledger_s3_bucket,
            self.purge_ledger_s3_access_key_id,
            self.purge_ledger_s3_secret_access_key,
        )
        if any(bucket) and not all(bucket):
            raise ValueError("the purge_ledger_s3_* settings must be set together")
        if self.environment == "production":
            # Without the offsite ledger a restored backup would bring purged data back.
            if self.purge_ledger_s3_endpoint is None:
                raise ValueError("the purge_ledger_s3_* settings are required in production")
            if self.purge_ledger_s3_endpoint.scheme != "https":
                raise ValueError("purge_ledger_s3_endpoint must use https in production")
            if self.subject_hash_pepper is None:
                raise ValueError("subject_hash_pepper is required in production")
        return self


class Settings(AppleSettings):
    """API settings. Church identity has no default (CLAUDE.md rule 12)."""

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

    # A pickup point farther than this from the venue is refused (plan EC-T3).
    max_pickup_distance_km: Annotated[int, Field(ge=1, le=500)] = 50

    # Access-token keys by `kid`. The first one signs, all of them verify (rotation).
    jwt_signing_keys: dict[NonBlank, SigningKey] = Field(default_factory=dict)
    consent_versions: ConsentVersions = ConsentVersions()

    # Google sign-in. Android has one client id per signing certificate.
    google_web_client_id: NonBlank | None = None
    google_ios_client_id: NonBlank | None = None
    google_android_client_ids: tuple[NonBlank, ...] = ()

    # Admin console (CS-006). It answers 404 until it has its address and one provider.
    admin_base_url: HttpUrl | None = None
    google_web_client_secret: SecretStr | None = None
    apple_services_id: NonBlank | None = None

    @model_validator(mode="after")
    def _check_auth(self) -> Self:
        if self.environment == "production" and not self.jwt_signing_keys:
            raise ValueError("jwt_signing_keys is required in production")
        google_apps = self.google_ios_client_id or self.google_android_client_ids
        if bool(google_apps) != bool(self.google_web_client_id):
            raise ValueError("google_web_client_id goes with the iOS and Android client ids")
        return self

    @model_validator(mode="after")
    def _check_admin(self) -> Self:
        if self.google_web_client_secret and not self.google_web_client_id:
            raise ValueError("google_web_client_secret needs google_web_client_id")
        if self.apple_services_id and not self.apple_bundle_id:
            raise ValueError("apple_services_id needs the apple_* settings")
        if self.admin_base_url is None:
            return self
        if (self.admin_base_url.path or "").rstrip("/") != "/admin" or self.admin_base_url.query:
            raise ValueError("admin_base_url must end in /admin")
        if self.environment == "production" and self.admin_base_url.scheme != "https":
            raise ValueError("admin_base_url must use https in production")
        return self


class MigrationSettings(_EnvSettings):
    """Read only by Alembic: the API and the worker never see the owner credentials."""

    migration_database_url: AsyncpgDsn
