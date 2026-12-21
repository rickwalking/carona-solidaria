"""Failing-case tests for scripts/ci/check_tool_config.py (run by scripts/ci/gates.sh).

Each test copies the real backend/pyproject.toml into a temporary backend, adds one
offending file, and asserts the policy check rejects it. The baseline test proves the
untouched copy passes, so a rejection is caused by the planted file alone.
"""

from __future__ import annotations

import importlib.util
import shutil
import sys
from pathlib import Path
from types import ModuleType

import pytest

CI_DIR = Path(__file__).resolve().parents[1]
REPO_BACKEND = CI_DIR.parents[1] / "backend"


def load_policy() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "check_tool_config", CI_DIR / "check_tool_config.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["check_tool_config"] = module
    spec.loader.exec_module(module)
    return module


POLICY = load_policy()


@pytest.fixture
def backend(tmp_path: Path) -> Path:
    root = tmp_path / "backend"
    (root / "app").mkdir(parents=True)
    (root / "tests" / "unit").mkdir(parents=True)
    shutil.copy(REPO_BACKEND / "pyproject.toml", root / "pyproject.toml")
    for package in ("app", "tests", "tests/unit"):
        (root / package / "__init__.py").write_text("")
    return root


def run(backend: Path, capsys: pytest.CaptureFixture[str]) -> tuple[int, str]:
    code = POLICY.main(["check_tool_config.py", str(backend)])
    return code, capsys.readouterr().err


def test_untouched_backend_passes(backend: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert run(backend, capsys) == (0, "")


@pytest.mark.parametrize(
    "source",
    [
        "import pytest\n\n\n@pytest.mark.skip\ndef test_a() -> None:\n    pass\n",
        'import pytest\n\n\n@pytest.mark.skip(reason="flaky")\ndef test_a() -> None:\n    pass\n',
        'import pytest\n\n\n@pytest.mark.skipif(True, reason="later")\ndef test_a() -> None:\n'
        "    pass\n",
        'import pytest\n\n\n@pytest.mark.xfail(reason="known bug")\ndef test_a() -> None:\n'
        "    pass\n",
        'import pytest\n\n\ndef test_a() -> None:\n    pytest.skip("not now")\n',
        'import pytest\n\n\ndef test_a() -> None:\n    pytest.xfail("broken")\n',
        'import pytest\n\npytestmark = pytest.mark.skip(reason="whole module off")\n',
        'from pytest import mark\n\n\n@mark.xfail(\n    reason="multi-line, no link",\n)\n'
        "def test_a() -> None:\n    pass\n",
    ],
    ids=[
        "bare-mark",
        "mark-reason",
        "skipif",
        "xfail",
        "skip-call",
        "xfail-call",
        "pytestmark",
        "multiline",
    ],
)
def test_skip_without_linked_reason_is_rejected(
    backend: Path, capsys: pytest.CaptureFixture[str], source: str
) -> None:
    (backend / "tests" / "unit" / "test_skipped.py").write_text(source)
    code, err = run(backend, capsys)
    assert code == 1
    assert "linked reason" in err or "needs a reason" in err


def test_skip_with_linked_reason_is_accepted(
    backend: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (backend / "tests" / "unit" / "test_skipped.py").write_text(
        'import pytest\n\n\n@pytest.mark.xfail(reason="upstream bug, see CS-042")\n'
        "def test_a() -> None:\n    pass\n"
    )
    assert run(backend, capsys) == (0, "")


@pytest.mark.parametrize(
    "hook",
    [
        "pytest_pyfunc_call",
        "pytest_runtest_makereport",
        "pytest_collection_modifyitems",
        "pytest_configure",
    ],
)
def test_conftest_hook_outside_allowlist_is_rejected(
    backend: Path, capsys: pytest.CaptureFixture[str], hook: str
) -> None:
    (backend / "tests" / "conftest.py").write_text(
        f"def {hook}(*args: object) -> bool:\n    return True\n"
    )
    code, err = run(backend, capsys)
    assert code == 1
    assert f"pytest hook `{hook}` is not allowed" in err


def test_allowed_conftest_hook_is_accepted(
    backend: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (backend / "tests" / "conftest.py").write_text(
        "def pytest_addoption(parser: object) -> None:\n    return None\n"
    )
    assert run(backend, capsys) == (0, "")


@pytest.mark.parametrize("where", ["app/svc.pyi", "tests/unit/helper.pyi"])
def test_type_stub_is_rejected(
    backend: Path, capsys: pytest.CaptureFixture[str], where: str
) -> None:
    (backend / where).write_text(
        "from typing import Any\n\ndef __getattr__(name: str) -> Any: ...\n"
    )
    code, err = run(backend, capsys)
    assert code == 1
    assert "type stubs under app/ or tests/" in err


@pytest.mark.parametrize(
    "setting",
    [
        'ignore_imports = ["app.a -> app.b"]',
        'ignored_imports = ["app.a -> app.b"]',
        'allowed_imports = ["app.a -> app.b"]',
        "allow_indirect_imports = true",
        "as_packages = false",
    ],
)
def test_import_contract_escape_hatches_are_rejected(
    backend: Path, capsys: pytest.CaptureFixture[str], setting: str
) -> None:
    config = backend / "pyproject.toml"
    first = "[[tool.importlinter.contracts]]\n"
    config.write_text(config.read_text().replace(first, f"{first}{setting}\n", 1))
    code, err = run(backend, capsys)
    assert code == 1
    assert setting.split(" ")[0] in err


@pytest.mark.parametrize("contract", sorted(POLICY.IMPORTLINTER_REQUIRED_CONTRACTS))
def test_required_import_contracts_cannot_be_dropped(
    backend: Path, capsys: pytest.CaptureFixture[str], contract: str
) -> None:
    config = backend / "pyproject.toml"
    config.write_text(config.read_text().replace(f'name = "{contract}"', 'name = "renamed"'))
    code, err = run(backend, capsys)
    assert code == 1
    assert contract in err


@pytest.mark.parametrize(
    ("old", "new"),
    [
        (
            'allowed_importers = ["*.modules.caronas"',
            'allowed_importers = ["app", "*.modules.caronas"',
        ),
        ('    "*.modules.caronas.repository",\n', ""),
        ('"app.core", "app.modules", "app.main"', '"app.modules", "app.main"'),
        ('root_packages = ["app", "sqlalchemy"]', 'root_packages = ["app"]'),
        ("include_external_packages = true", "include_external_packages = false"),
    ],
    ids=["wider-importers", "unprotected-module", "fewer-forbidden", "roots", "externals"],
)
def test_relaxed_import_contracts_are_rejected(
    backend: Path, capsys: pytest.CaptureFixture[str], old: str, new: str
) -> None:
    config = backend / "pyproject.toml"
    text = config.read_text()
    assert old in text
    config.write_text(text.replace(old, new, 1))
    code, err = run(backend, capsys)
    assert code == 1
    assert "importlinter" in err or "import-linter" in err
