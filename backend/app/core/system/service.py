"""Readiness check and public app config."""

import asyncio
import hashlib
import logging
from http import HTTPStatus
from typing import Protocol

from sqlalchemy.exc import SQLAlchemyError

from app.core.errors import AppError
from app.core.settings import Settings
from app.core.system.schemas import AppConfigRead, PlatformVersions, StoreUrls
from app.shared.queues import Queue

READY_TIMEOUT_SECONDS = 3
logger = logging.getLogger(__name__)


class QueueCatalog(Protocol):
    async def queue_names(self) -> set[str]: ...


class NotReadyError(AppError):
    status = HTTPStatus.SERVICE_UNAVAILABLE


class DatabaseUnavailableError(NotReadyError):
    code = "database-unavailable"


class QueuesMissingError(NotReadyError):
    code = "queues-missing"


async def check_ready(catalog: QueueCatalog) -> None:
    """Raise `NotReadyError` unless the database answers and every pgmq queue exists."""
    try:
        async with asyncio.timeout(READY_TIMEOUT_SECONDS):
            existing = await catalog.queue_names()
    except (SQLAlchemyError, OSError) as exc:  # OSError includes TimeoutError
        logger.warning("readiness check failed", extra={"error": type(exc).__name__})
        raise DatabaseUnavailableError from exc
    if missing := set(Queue) - existing:
        logger.warning("pgmq queues are missing", extra={"queues": sorted(missing)})
        raise QueuesMissingError


def build_app_config(settings: Settings) -> AppConfigRead:
    return AppConfigRead(
        min_supported_version=PlatformVersions(
            ios=settings.min_supported_version_ios,
            android=settings.min_supported_version_android,
        ),
        church_name=settings.church_name,
        accent_color=settings.church_accent_color,
        logo_url=str(settings.church_logo_url),
        support_contact=str(settings.church_support_contact),
        approval_time_text=settings.church_approval_time_text,
        store_urls=StoreUrls(
            ios=str(settings.store_url_ios) if settings.store_url_ios else None,
            android=str(settings.store_url_android) if settings.store_url_android else None,
        ),
        devotional=list(settings.church_devotional),
    )


def compute_etag(body: bytes) -> str:
    return f'"{hashlib.sha256(body).hexdigest()[:32]}"'


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """`If-None-Match` uses weak comparison and may list several tags (RFC 9110)."""
    if if_none_match is None:
        return False
    candidates = {tag.strip().removeprefix("W/") for tag in if_none_match.split(",")}
    return "*" in candidates or etag in candidates
