"""Fixtures shared by unit and integration tests."""

import pytest

from app.core.settings import Settings
from tests.helpers.settings import make_settings


@pytest.fixture
def settings() -> Settings:
    return make_settings()
