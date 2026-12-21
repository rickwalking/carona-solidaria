"""API entry point: `python -m app.serve`."""

import uvicorn

from app.core.logging import configure_logging
from app.core.sentry import init_sentry
from app.core.settings import Settings
from app.main import create_app


def main() -> None:
    settings = Settings()
    configure_logging(settings.log_level)
    init_sentry(settings)
    # One process: the short-window rate limits are in memory (plan section 6).
    uvicorn.run(
        create_app(settings),
        host="0.0.0.0",  # noqa: S104 -- container port; Compose binds it to loopback (ADR 0010)
        port=8000,
        log_config=None,
        access_log=False,
        server_header=False,
    )


if __name__ == "__main__":
    main()
