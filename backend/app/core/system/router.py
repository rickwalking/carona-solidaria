"""Public operational routes. Each one is in the approval-gate allowlist."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.errors import problem_doc
from app.core.system.repository import SystemRepository
from app.core.system.schemas import AppConfigRead, HealthRead, ReadyRead
from app.core.system.service import (
    build_app_config,
    check_ready,
    check_worker,
    compute_etag,
    etag_matches,
)

CONFIG_CACHE_CONTROL = "public, max-age=300"

probes = APIRouter(tags=["system"])
router = APIRouter(tags=["system"])


@probes.get("/health", operation_id="getHealth")
async def health() -> HealthRead:
    """The process is up. Does not touch the database."""
    return HealthRead(status="ok")


@probes.get(
    "/ready",
    operation_id="getReady",
    responses={503: problem_doc("Database unreachable, pgmq queues missing or worker stale")},
)
async def ready(session: Annotated[AsyncSession, Depends(get_session)]) -> ReadyRead:
    """The database is reachable, the pgmq queues exist and the worker is alive."""
    repository = SystemRepository(session)
    await check_ready(repository)
    await check_worker(repository)
    return ReadyRead(status="ready")


@router.get(
    "/config",
    operation_id="getConfig",
    response_model=AppConfigRead,
    responses={304: {"description": "Not modified: `If-None-Match` has the current ETag"}},
)
async def config(request: Request) -> Response:
    """Public app bootstrap config. Cacheable, no personal data."""
    body = build_app_config(request.app.state.settings).model_dump_json().encode()
    etag = compute_etag(body)
    headers = {"ETag": etag, "Cache-Control": CONFIG_CACHE_CONTROL}
    if etag_matches(request.headers.getlist("If-None-Match"), etag):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)
