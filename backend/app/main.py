"""Application factory. Importing this module does no I/O and needs no environment."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI

from app.admin.console import mount_console
from app.core.auth import build_auth
from app.core.db import create_engine, create_sessionmaker
from app.core.errors import register_error_handlers
from app.core.openapi import install_openapi
from app.core.request_context import RequestContextMiddleware
from app.core.settings import Settings
from app.core.system.router import probes
from app.core.system.router import router as system_router
from app.modules.caronas.router import router as caronas_router
from app.modules.events.router import router as events_router
from app.modules.membership.router import auth, me, safety
from app.modules.notifications.router import devices, inbox
from app.personal_data import build_holders
from app.web.router import pages

API_PREFIX = "/api/v1"


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the API. `make contract` calls it without settings to read the schema only;
    serving requests reads them from the environment at startup."""

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.settings = settings or Settings()
        engine = app.state.engine = create_engine(app.state.settings)
        app.state.sessionmaker = create_sessionmaker(engine)
        async with httpx.AsyncClient() as http:
            app.state.auth = build_auth(app.state.settings, http)
            yield
        await engine.dispose()

    app = FastAPI(
        title="Carona Solidária API",
        version="1",
        lifespan=lifespan,
        # The contract is committed in contract/openapi.json. Serving it, or the docs UI,
        # would add public routes outside the approval-gate allowlist.
        openapi_url=None,
    )
    app.state.personal_data = build_holders()
    app.add_middleware(RequestContextMiddleware)
    register_error_handlers(app)
    install_openapi(app)
    app.include_router(probes)
    app.include_router(pages)
    app.include_router(system_router, prefix=API_PREFIX)
    app.include_router(auth, prefix=API_PREFIX)
    app.include_router(me, prefix=API_PREFIX)
    app.include_router(safety, prefix=API_PREFIX)
    app.include_router(events_router, prefix=API_PREFIX)
    app.include_router(caronas_router, prefix=API_PREFIX)
    app.include_router(devices, prefix=API_PREFIX)
    app.include_router(inbox, prefix=API_PREFIX)
    mount_console(app)
    return app
