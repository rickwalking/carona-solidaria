"""Policy check for backend tool configuration (run by scripts/ci/gates.sh).

The gates read ruff, mypy, pytest and import-linter settings from backend/pyproject.toml.
This check makes sure that file can only make them stricter, never narrow what they
look at. It fails on:

- config files that override pyproject.toml (ruff.toml, mypy.ini, setup.cfg, ...);
- ruff excludes or ignored rules, a select list missing a required rule family, or
  per-file ignores beyond the allowed set;
- mypy without strict, with excludes, ignored errors or disabled error codes, or with
  overrides that do more than ignore missing imports of third-party packages;
- pytest collection-narrowing settings (the gates override them; keeping them out makes
  plain local runs collect the same tests) and any [tool.coverage] section (coverage
  settings live in scripts/ci/coverage.rc).

Usage: python check_tool_config.py <backend dir>
"""

from __future__ import annotations

import sys
import tomllib
from pathlib import Path
from typing import Any

OVERRIDING_FILES = (
    "ruff.toml",
    ".ruff.toml",
    "mypy.ini",
    ".mypy.ini",
    "setup.cfg",
    "tox.ini",
    "pytest.ini",
    ".pytest.ini",
    ".coveragerc",
    ".importlinter",
)

RUFF_REQUIRED_SELECT = frozenset(
    {"E", "W", "F", "I", "B", "UP", "N", "S", "SIM", "RUF", "ASYNC", "PT", "C4", "DTZ", "T20"}
)
RUFF_FORBIDDEN_KEYS = ("exclude", "extend-exclude", "include", "extend-include")
RUFF_LINT_FORBIDDEN_KEYS = ("ignore", "extend-ignore", "exclude")
# Ratchet: entries may be removed, never added or widened.
RUFF_ALLOWED_PER_FILE_IGNORES = {"tests/**": frozenset({"S101"})}

MYPY_FORBIDDEN_KEYS = (
    "exclude",
    "ignore_errors",
    "disable_error_code",
    "follow_imports",
    "ignore_missing_imports",
    "allow_untyped_defs",
    "allow_untyped_calls",
    "allow_incomplete_defs",
    "allow_untyped_decorators",
    "allow_any_generics",
    "implicit_reexport",
    "implicit_optional",
)
MYPY_REQUIRED_FILES = ["app", "tests"]
MYPY_OVERRIDE_ALLOWED_KEYS = frozenset({"module", "ignore_missing_imports"})
FIRST_PARTY = ("app", "tests")

# The gates override these with -o; kept out so plain local runs collect the same tests.
PYTEST_FORBIDDEN_KEYS = ("python_files", "python_classes", "python_functions", "norecursedirs")


def table(data: dict[str, Any], *path: str) -> dict[str, Any]:
    node: Any = data
    for key in path:
        node = node.get(key, {}) if isinstance(node, dict) else {}
    return node if isinstance(node, dict) else {}


def check_ruff(tool: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    ruff = table(tool, "ruff")
    lint = table(ruff, "lint")
    errors += [f"[tool.ruff] must not set `{k}`" for k in RUFF_FORBIDDEN_KEYS if k in ruff]
    errors += [
        f"[tool.ruff.lint] must not set `{k}`" for k in RUFF_LINT_FORBIDDEN_KEYS if k in lint
    ]
    missing = RUFF_REQUIRED_SELECT - set(lint.get("select", []))
    if missing:
        errors.append(f"[tool.ruff.lint] select is missing {sorted(missing)}")
    for pattern, codes in table(lint, "per-file-ignores").items():
        allowed = RUFF_ALLOWED_PER_FILE_IGNORES.get(pattern, frozenset())
        extra = set(codes) - allowed
        if extra:
            errors.append(f"[tool.ruff.lint.per-file-ignores] {pattern!r} adds {sorted(extra)}")
    return errors


def check_mypy(tool: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    mypy = table(tool, "mypy")
    if mypy.get("strict") is not True:
        errors.append("[tool.mypy] must set `strict = true`")
    if mypy.get("files") != MYPY_REQUIRED_FILES:
        errors.append(f"[tool.mypy] files must be {MYPY_REQUIRED_FILES}")
    errors += [f"[tool.mypy] must not set `{k}`" for k in MYPY_FORBIDDEN_KEYS if k in mypy]
    errors += [
        f"[tool.mypy] must not relax `{k}`"
        for k, v in mypy.items()
        if k.startswith(("warn_", "strict_", "disallow_", "check_")) and v is False
    ]
    for override in mypy.get("overrides", []):
        extra = set(override) - MYPY_OVERRIDE_ALLOWED_KEYS
        modules = override.get("module", [])
        modules = [modules] if isinstance(modules, str) else modules
        if extra:
            errors.append(f"[[tool.mypy.overrides]] {modules} may only set ignore_missing_imports")
        first_party = [m for m in modules if m.split(".")[0] in FIRST_PARTY]
        if first_party:
            errors.append(f"[[tool.mypy.overrides]] must not target first-party {first_party}")
    return errors


def check_pytest_and_coverage(tool: dict[str, Any]) -> list[str]:
    ini = table(tool, "pytest", "ini_options")
    errors = [
        f"[tool.pytest.ini_options] must not set `{k}` (the gates own it)"
        for k in PYTEST_FORBIDDEN_KEYS
        if k in ini
    ]
    if "coverage" in tool:
        errors.append(
            "[tool.coverage] is not allowed; coverage settings live in scripts/ci/coverage.rc"
        )
    return errors


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        sys.stderr.write(__doc__ or "")
        return 2
    backend = Path(argv[1])
    errors = [
        f"{name} overrides pyproject.toml tool settings; not allowed"
        for name in OVERRIDING_FILES
        if (backend / name).exists()
    ]
    tool = table(tomllib.loads((backend / "pyproject.toml").read_text()), "tool")
    errors += check_ruff(tool) + check_mypy(tool) + check_pytest_and_coverage(tool)
    for error in errors:
        sys.stderr.write(f"check_tool_config: {error}\n")
    if not errors:
        sys.stdout.write("check_tool_config: backend tool configuration is within policy\n")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
