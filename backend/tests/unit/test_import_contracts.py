"""Plants violations in a copy of `app` and runs import-linter on it (epic AC-4)."""

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2]
CONTEXTS = ("membership", "events", "caronas", "notifications")
ASYNC_SESSION = "from sqlalchemy.ext.asyncio import AsyncSession\n"


@pytest.fixture
def backend(tmp_path: Path) -> Path:
    """A copy of the backend with the four contexts present and correctly wired."""
    shutil.copy(BACKEND / "pyproject.toml", tmp_path)
    shutil.copytree(BACKEND / "app", tmp_path / "app")
    for context in CONTEXTS:
        package = tmp_path / "app/modules" / context
        package.mkdir(exist_ok=True)
        prefix = f"from app.modules.{context}"
        for name, source in {
            "__init__": "",
            "models": "from app.shared.orm import Base\n",
            "events": "",
            "schemas": "",
            "repository": f"{ASYNC_SESSION}{prefix} import models\n",
            "service": f"{ASYNC_SESSION}{prefix} import repository\n",
            "deps": f"from app.core.db import get_session\n{prefix} import service\n",
            "router": f"{prefix} import deps, schemas\n",
        }.items():
            (package / f"{name}.py").write_text(source)
    return tmp_path


def lint(backend: Path) -> tuple[int, str]:
    code = "import sys; from importlinter.cli import lint_imports_command as c; c()"
    result = subprocess.run(  # noqa: S603 -- fixed command on a temporary copy (CS-002)
        [sys.executable, "-c", code, "--no-cache"],
        cwd=backend,
        env={"PYTHONPATH": str(backend), "COLUMNS": "400"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return result.returncode, result.stdout + result.stderr


def test_allowed_imports_pass(backend: Path) -> None:
    service = backend / "app/modules/caronas/service.py"
    service.write_text(
        service.read_text() + "from app.modules.membership import deps, service as membership\n"
    )
    code, output = lint(backend)
    assert code == 0, output
    assert "0 broken" in output


@pytest.mark.parametrize(
    ("module", "source", "contract"),
    [
        (
            "modules/caronas/service.py",
            "from app.modules.membership.models import Base\n",
            "membership internals are private",
        ),
        (
            "modules/caronas/service.py",
            "from app.modules.events import repository\n",
            "events internals are private",
        ),
        (
            "modules/notifications/service.py",
            "from app.modules.caronas import schemas\n",
            "caronas internals are private",
        ),
        (
            "modules/membership/deps.py",
            "from app.modules.notifications import models\n",
            "notifications internals are private",
        ),
        (
            "modules/caronas/models.py",
            ASYNC_SESSION,
            "async session is imported only where sessions belong",
        ),
        (
            "modules/caronas/models.py",
            "from app.core.db import get_session\n",
            "models do not reach the session, repositories or services",
        ),
        (
            "modules/caronas/models.py",
            "from app.modules.caronas import service\n",
            "models do not reach the session, repositories or services",
        ),
        (
            "modules/caronas/router.py",
            "from app.modules.caronas import repository\n",
            "repositories are used only by services and deps",
        ),
        (
            "shared/clock.py",
            "from app.modules.events import service\n",
            "shared kernel imports no other layer",
        ),
        (
            "core/errors.py",
            "from app.modules.events import service\n",
            "core does not import contexts",
        ),
    ],
)
def test_planted_violation_breaks_its_contract(
    backend: Path, module: str, source: str, contract: str
) -> None:
    (backend / "app" / module).write_text(source)
    code, output = lint(backend)
    assert code == 1, output
    assert f"{contract} BROKEN" in output


def test_every_context_has_a_privacy_contract() -> None:
    config = (BACKEND / "pyproject.toml").read_text()
    for package in (BACKEND / "app/modules").iterdir():
        if (package / "__init__.py").exists():
            assert f'name = "{package.name} internals are private"' in config
