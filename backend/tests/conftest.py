"""Fixtures shared by unit and integration tests."""

from collections.abc import Iterator
from typing import Any

import pytest
import sentry_sdk

from app.core import sentry
from app.core.settings import Settings
from tests.helpers.sentry import DSN, CapturingTransport
from tests.helpers.settings import make_settings


@pytest.fixture
def settings() -> Settings:
    return make_settings()


@pytest.fixture
def transport(monkeypatch: pytest.MonkeyPatch) -> Iterator[CapturingTransport]:
    capturing = CapturingTransport()
    real_init = sentry_sdk.init

    def init(**options: Any) -> None:
        real_init(**options, transport=capturing)

    monkeypatch.setattr(sentry_sdk, "init", init)
    sentry.init_sentry(make_settings(sentry_dsn=DSN))
    yield capturing
    real_init()
