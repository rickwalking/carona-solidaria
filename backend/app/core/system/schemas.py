"""DTOs of the operational endpoints."""

from typing import Literal

from pydantic import BaseModel

from app.core.settings import DevotionalVerse


class HealthRead(BaseModel):
    status: Literal["ok"] = "ok"


class ReadyRead(BaseModel):
    status: Literal["ready"] = "ready"


class PlatformVersions(BaseModel):
    ios: str
    android: str


class StoreUrls(BaseModel):
    """`null` until the app is published in that store."""

    ios: str | None
    android: str | None


class AppConfigRead(BaseModel):
    """What the app needs before sign-in. Public: it must never carry personal data."""

    min_supported_version: PlatformVersions
    church_name: str
    accent_color: str
    logo_url: str
    support_contact: str
    approval_time_text: str | None
    store_urls: StoreUrls
    devotional: list[DevotionalVerse]
