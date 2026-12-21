"""Policy check for the backend tool configuration and sources (run by scripts/ci/gates.sh).

The gates read ruff, mypy, pytest and import-linter settings from backend/pyproject.toml,
and pytest loads conftest.py files from the tests. This check makes sure the policed
package can only make the tools stricter, never narrow what they look at or rewrite
their results. Settings are checked against allowlists, so an unknown key fails until a
reviewed edit of this file accepts it. It fails on:

- config files that override pyproject.toml (ruff.toml, mypy.ini, setup.cfg, ...);
- ruff keys outside the allowlist (excludes, ignores, `extend`, extra per-file ignores),
  or a select list missing a required rule family;
- mypy without strict, keys outside the allowlist, relaxed checks, `files` that do not
  include app and tests, or overrides that do more than ignore missing third-party imports;
- pytest collection settings, pytest plugin entry points, and a [tool.coverage] section;
- import-linter: a required contract missing, or ignore/indirect-import escape hatches;
- conftest.py or test code that implements any pytest hook outside a small allowlist
  (hooks can deselect, skip or rewrite results), or loads plugins through `pytest_plugins`;
- skip/skipif/xfail/importorskip (decorator, call or `pytestmark` form) without a reason
  that links a story, ADR, issue or URL;
- type stubs (*.pyi) under app/ or tests/, which would hide the module from mypy;
- inline suppressions (`type: ignore`, `noqa`, `pragma: no cover`, `# mypy:` file
  comments) without a linked reason on the same line (CLAUDE.md rule 7);
- a directory under app/ holding Python files without an __init__.py (coverage would
  not see untested modules in it);
- a Python file under tests/ that pytest would not collect and that is not a conftest,
  __init__ or a helper module (e.g. `foo_test.py`, which would silently never run).

Usage: python check_tool_config.py <backend dir>
"""

from __future__ import annotations

import ast
import re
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

# --- ruff -------------------------------------------------------------------------------
RUFF_REQUIRED_SELECT = frozenset(
    {"E", "W", "F", "I", "B", "UP", "N", "S", "SIM", "RUF", "ASYNC", "PT", "C4", "DTZ", "T20"}
)
RUFF_ALLOWED_KEYS = frozenset(
    {"target-version", "line-length", "indent-width", "src", "lint", "format", "preview"}
)
RUFF_LINT_ALLOWED_KEYS = frozenset(
    {"select", "extend-select", "per-file-ignores", "preview", "task-tags"}
)
RUFF_FORMAT_ALLOWED_KEYS = frozenset(
    {
        "quote-style",
        "indent-style",
        "line-ending",
        "skip-magic-trailing-comma",
        "docstring-code-format",
        "docstring-code-line-length",
        "preview",
    }
)
# Plugin settings tables under [tool.ruff.lint] (flake8-tidy-imports, isort, ...) are
# allowed, but none of their keys may ignore, exclude or allow anything.
RUFF_PLUGIN_FORBIDDEN_KEY = re.compile(r"ignore|exclude|allow|extend")
# (per-file-ignores itself is policed against RUFF_ALLOWED_PER_FILE_IGNORES below.)
# Ratchet: entries may be removed, never added or widened.
RUFF_ALLOWED_PER_FILE_IGNORES = {"tests/**": frozenset({"S101"})}

# --- mypy -------------------------------------------------------------------------------
MYPY_ALLOWED_KEYS = frozenset(
    {
        "python_version",
        "strict",
        "files",
        "plugins",
        "overrides",
        "mypy_path",
        "explicit_package_bases",
        "enable_error_code",
        "extra_checks",
        "pretty",
        "show_error_codes",
        "show_column_numbers",
        "show_error_context",
        "cache_dir",
    }
)
# Any of these may be set, but only to true (they only make mypy stricter).
MYPY_STRICTNESS_PREFIXES = ("warn_", "disallow_", "strict_", "check_", "no_implicit_")
MYPY_REQUIRED_FILES = frozenset({"app", "tests"})
MYPY_OVERRIDE_ALLOWED_KEYS = frozenset({"module", "ignore_missing_imports"})
FIRST_PARTY = ("app", "tests")

# --- pytest / coverage / import-linter --------------------------------------------------
PYTEST_FORBIDDEN_KEYS = ("python_files", "python_classes", "python_functions", "norecursedirs")
# Ratchet: contracts may be added here, never removed or relaxed. The full content is pinned:
# a wider `allowed_importers` or a shorter `forbidden_modules` would silence a contract that
# keeps its name. What each one catches is tested in
# backend/tests/unit/test_import_contracts.py.
IMPORTLINTER_ROOT_PACKAGES = {"app", "sqlalchemy"}
IMPORTLINTER_REQUIRED_CONTRACTS: dict[str, dict[str, Any]] = {
    "app does not import test tooling": {
        "type": "forbidden",
        "source_modules": [
            "app",
        ],
        "forbidden_modules": [
            "pytest",
            "_pytest",
        ],
    },
    "shared kernel imports no other layer": {
        "type": "forbidden",
        "source_modules": [
            "app.shared",
        ],
        "forbidden_modules": [
            "app.core",
            "app.modules",
            "app.main",
            "app.serve",
            "app.worker",
        ],
    },
    "core does not import contexts": {
        "type": "forbidden",
        "source_modules": [
            "app.core",
        ],
        "forbidden_modules": [
            "app.modules",
            "app.main",
            "app.serve",
            "app.worker",
        ],
    },
    "models do not reach the session, repositories or services": {
        "type": "forbidden",
        "source_modules": [
            "app.modules.*.models",
        ],
        "forbidden_modules": [
            "app.core.db",
            "app.core.system",
            "app.worker",
            "app.modules.*.repository",
            "app.modules.*.service",
            "app.modules.*.deps",
            "app.modules.*.router",
        ],
    },
    "async session is imported only where sessions belong": {
        "type": "protected",
        "protected_modules": [
            "sqlalchemy.ext.asyncio",
        ],
        "allowed_importers": [
            "sqlalchemy",
            "app.core.db",
            "app.core.system",
            "app.worker",
            "app.modules.*.repository",
            "app.modules.*.service",
            "app.modules.*.deps",
            "app.modules.*.router",
        ],
    },
    "repositories are used only by services and deps": {
        "type": "protected",
        "protected_modules": [
            "app.modules.*.repository",
        ],
        "allowed_importers": [
            "app.modules.*.service",
            "app.modules.*.deps",
        ],
    },
    "membership internals are private": {
        "type": "protected",
        "protected_modules": [
            "*.modules.membership.models",
            "*.modules.membership.repository",
            "*.modules.membership.events",
            "*.modules.membership.schemas",
            "*.modules.membership.router",
        ],
        "allowed_importers": [
            "*.modules.membership",
            "*.admin",
            "app.main",
        ],
    },
    "events internals are private": {
        "type": "protected",
        "protected_modules": [
            "*.modules.events.models",
            "*.modules.events.repository",
            "*.modules.events.events",
            "*.modules.events.schemas",
            "*.modules.events.router",
        ],
        "allowed_importers": [
            "*.modules.events",
            "*.admin",
            "app.main",
        ],
    },
    "caronas internals are private": {
        "type": "protected",
        "protected_modules": [
            "*.modules.caronas.models",
            "*.modules.caronas.repository",
            "*.modules.caronas.events",
            "*.modules.caronas.schemas",
            "*.modules.caronas.router",
            "*.modules.caronas.privacy",
        ],
        "allowed_importers": [
            "*.modules.caronas",
            "*.admin",
            "app.main",
        ],
    },
    "notifications internals are private": {
        "type": "protected",
        "protected_modules": [
            "*.modules.notifications.models",
            "*.modules.notifications.repository",
            "*.modules.notifications.events",
            "*.modules.notifications.schemas",
            "*.modules.notifications.router",
        ],
        "allowed_importers": [
            "*.modules.notifications",
            "*.admin",
            "app.main",
        ],
    },
}
IMPORTLINTER_ALLOWED_TOP_KEYS = frozenset(
    {"root_packages", "include_external_packages", "contracts"}
)
IMPORTLINTER_FORBIDDEN_CONTRACT_KEYS = frozenset(
    {
        "ignore_imports",
        "ignored_imports",
        "allowed_imports",
        "allow_indirect_imports",
        "as_packages",
        "unmatched_ignore_imports_alerting",
        "unmatched_ignored_imports_alerting",
    }
)

# --- sources ----------------------------------------------------------------------------
# Hooks that can deselect, skip or rewrite test results.
# Hooks test code may implement; any other `pytest_*` function is rejected.
ALLOWED_TEST_HOOKS = frozenset({"pytest_addoption", "pytest_generate_tests"})
SKIP_CALLS = frozenset({"skip", "skipif", "xfail", "importorskip"})
RESULT_REWRITE = re.compile(r"\.(outcome|longrepr|passed|failed|skipped)\s*=(?!=)")
PLUGIN_LOAD = re.compile(r"^\s*pytest_plugins\s*=", re.MULTILINE)
SUPPRESSION = re.compile(
    r"#\s*(type:\s*ignore|noqa|pragma[:\s]*no\s*cover|mypy:\s*\S|nosec|ruff:\s*noqa)",
    re.IGNORECASE,
)
LINKED_REASON = re.compile(r"\b(CS-\d+|ADR[- ]?\d{4})\b|https?://|#\d+\b")
TEST_SUPPORT_DIRS = frozenset({"helpers", "fixtures", "factories", "support"})
SKIP_DIRS = frozenset({".venv", "node_modules", ".mypy_cache", ".ruff_cache", ".pytest_cache"})


def table(data: dict[str, Any], *path: str) -> dict[str, Any]:
    node: Any = data
    for key in path:
        node = node.get(key, {}) if isinstance(node, dict) else {}
    return node if isinstance(node, dict) else {}


def unknown(keys: set[str], allowed: frozenset[str], where: str) -> list[str]:
    return [f"{where} key `{k}` is not allowed" for k in sorted(keys - allowed)]


def check_ruff(tool: dict[str, Any]) -> list[str]:
    ruff = table(tool, "ruff")
    lint = table(ruff, "lint")
    errors = unknown(set(ruff), RUFF_ALLOWED_KEYS, "[tool.ruff]")
    errors += unknown(set(table(ruff, "format")), RUFF_FORMAT_ALLOWED_KEYS, "[tool.ruff.format]")
    for key, value in lint.items():
        if key == "per-file-ignores":
            continue
        if isinstance(value, dict) and RUFF_PLUGIN_FORBIDDEN_KEY.search(key):
            errors.append(f"[tool.ruff.lint] key `{key}` is not allowed")
        elif isinstance(value, dict):
            errors += [
                f"[tool.ruff.lint.{key}] key `{sub}` is not allowed"
                for sub in value
                if RUFF_PLUGIN_FORBIDDEN_KEY.search(sub)
            ]
        elif key not in RUFF_LINT_ALLOWED_KEYS:
            errors.append(f"[tool.ruff.lint] key `{key}` is not allowed")
    missing = RUFF_REQUIRED_SELECT - set(lint.get("select", []))
    if missing:
        errors.append(f"[tool.ruff.lint] select is missing {sorted(missing)}")
    for pattern, codes in table(lint, "per-file-ignores").items():
        extra = set(codes) - RUFF_ALLOWED_PER_FILE_IGNORES.get(pattern, frozenset())
        if extra:
            errors.append(f"[tool.ruff.lint.per-file-ignores] {pattern!r} adds {sorted(extra)}")
    return errors


def check_mypy(tool: dict[str, Any]) -> list[str]:
    mypy = table(tool, "mypy")
    errors: list[str] = []
    if mypy.get("strict") is not True:
        errors.append("[tool.mypy] must set `strict = true`")
    if not set(mypy.get("files", [])) >= MYPY_REQUIRED_FILES:
        errors.append(f"[tool.mypy] files must include {sorted(MYPY_REQUIRED_FILES)}")
    for key, value in mypy.items():
        if key.startswith(MYPY_STRICTNESS_PREFIXES):
            if value is not True:
                errors.append(f"[tool.mypy] `{key}` may only be set to true")
        elif key not in MYPY_ALLOWED_KEYS:
            errors.append(f"[tool.mypy] key `{key}` is not allowed")
    for override in mypy.get("overrides", []):
        modules = override.get("module", [])
        modules = [modules] if isinstance(modules, str) else modules
        if set(override) - MYPY_OVERRIDE_ALLOWED_KEYS:
            errors.append(f"[[tool.mypy.overrides]] {modules} may only set ignore_missing_imports")
        first_party = [m for m in modules if m.split(".")[0] in FIRST_PARTY]
        if first_party:
            errors.append(f"[[tool.mypy.overrides]] must not target first-party {first_party}")
    return errors


def check_pytest_coverage_plugins(project: dict[str, Any], tool: dict[str, Any]) -> list[str]:
    ini = table(tool, "pytest", "ini_options")
    errors = [
        f"[tool.pytest.ini_options] must not set `{k}` (the gates own it)"
        for k in PYTEST_FORBIDDEN_KEYS
        if k in ini
    ]
    if "coverage" in tool:
        errors.append("[tool.coverage] is not allowed; settings live in scripts/ci/coverage.rc")
    if "pytest11" in table(project, "entry-points"):
        errors.append("[project.entry-points.pytest11] (a pytest plugin) is not allowed")
    return errors


def check_importlinter(tool: dict[str, Any]) -> list[str]:
    linter = table(tool, "importlinter")
    errors = unknown(set(linter), IMPORTLINTER_ALLOWED_TOP_KEYS, "[tool.importlinter]")
    contracts = linter.get("contracts", [])
    if set(linter.get("root_packages", [])) != IMPORTLINTER_ROOT_PACKAGES:
        errors.append(
            f"[tool.importlinter] root_packages must be {sorted(IMPORTLINTER_ROOT_PACKAGES)}"
        )
    if linter.get("include_external_packages") is not True:
        errors.append("[tool.importlinter] include_external_packages must be true")
    by_name = {c.get("name"): c for c in contracts}
    for name, pinned in IMPORTLINTER_REQUIRED_CONTRACTS.items():
        if name not in by_name:
            errors.append(f"[tool.importlinter] required contract missing: {name!r}")
            continue
        for key, expected in pinned.items():
            actual = by_name[name].get(key)
            same = (
                sorted(actual) == sorted(expected)
                if isinstance(actual, list)
                else actual == expected
            )
            if not same:
                errors.append(f"import-linter contract {name!r} differs from the policy in `{key}`")
    for contract in contracts:
        bad = sorted(IMPORTLINTER_FORBIDDEN_CONTRACT_KEYS & set(contract))
        if bad:
            errors.append(f"import-linter contract {contract.get('name')!r} sets {bad}")
    return errors


def python_files(backend: Path) -> list[Path]:
    return sorted(
        p for p in backend.rglob("*.py") if not SKIP_DIRS & set(p.relative_to(backend).parts)
    )


def skip_name(node: ast.expr) -> str | None:
    """`pytest.mark.skip`, `pytest.skip`, `mark.xfail`, `skip` ... -> "skip"/"xfail"/..."""
    name = node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", None)
    return name if name in SKIP_CALLS else None


def unlinked_skips(tree: ast.AST) -> list[tuple[int, str]]:
    """Skip/xfail uses whose reason does not link a story, ADR, issue or URL."""
    found: list[tuple[int, str]] = []
    called = {id(node.func) for node in ast.walk(tree) if isinstance(node, ast.Call)}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and (name := skip_name(node.func)):
            texts = [
                arg.value
                for arg in [
                    *node.args,
                    *(k.value for k in node.keywords if k.arg in {"reason", "msg"}),
                ]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
            ]
            if not any(LINKED_REASON.search(t) for t in texts):
                found.append(
                    (node.lineno, f"`{name}` needs a reason linking CS-###/ADR-####/#issue/URL")
                )
        elif isinstance(node, ast.Attribute) and id(node) not in called and skip_name(node):
            found.append((node.lineno, f"bare `{node.attr}` marker needs a linked reason"))
    return found


def check_sources(backend: Path) -> list[str]:
    errors: list[str] = []
    for stub in sorted(
        p for p in backend.rglob("*.pyi") if p.relative_to(backend).parts[0] in FIRST_PARTY
    ):
        errors.append(
            f"{stub.relative_to(backend)}: type stubs under app/ or tests/ hide code from mypy"
        )
    files = python_files(backend)
    for path in files:
        rel = path.relative_to(backend)
        text = path.read_text(encoding="utf-8")
        tree = ast.parse(text, filename=str(rel))
        if rel.parts[0] == "tests" or rel.name == "conftest.py":
            errors += [
                f"{rel}:{node.lineno}: pytest hook `{node.name}` is not allowed in test code"
                for node in ast.walk(tree)
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
                and node.name.startswith("pytest_")
                and node.name not in ALLOWED_TEST_HOOKS
            ]
            errors += [f"{rel}:{line}: {problem}" for line, problem in unlinked_skips(tree)]
            if RESULT_REWRITE.search(text):
                errors.append(f"{rel}: assigns to a test report outcome")
            if PLUGIN_LOAD.search(text):
                errors.append(f"{rel}: loads pytest plugins through `pytest_plugins`")
        for number, line in enumerate(text.splitlines(), start=1):
            if SUPPRESSION.search(line) and not LINKED_REASON.search(line):
                errors.append(f"{rel}:{number}: suppression without a linked reason (rule 7)")
    for path in files:
        rel = path.relative_to(backend)
        if rel.parts[0] != "tests" or TEST_SUPPORT_DIRS & set(rel.parts[1:-1]):
            continue
        if not (rel.name.startswith("test_") or rel.name in {"conftest.py", "__init__.py"}):
            errors.append(
                f"{rel}: not collected by pytest; name it test_*.py or move it under a "
                f"{'/'.join(sorted(TEST_SUPPORT_DIRS))} directory"
            )
    app = backend / "app"
    for directory in sorted({p.parent for p in files if app in p.parents or p.parent == app}):
        if not (directory / "__init__.py").exists():
            errors.append(f"{directory.relative_to(backend)}/ has Python files but no __init__.py")
    return errors


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        sys.stderr.write(__doc__ or "")
        return 2
    backend = Path(argv[1]).resolve()
    errors = [
        f"{name} overrides pyproject.toml tool settings; not allowed"
        for name in OVERRIDING_FILES
        if (backend / name).exists()
    ]
    pyproject = tomllib.loads((backend / "pyproject.toml").read_text(encoding="utf-8"))
    tool = table(pyproject, "tool")
    errors += check_ruff(tool) + check_mypy(tool) + check_importlinter(tool)
    errors += check_pytest_coverage_plugins(table(pyproject, "project"), tool)
    errors += check_sources(backend)
    for error in errors:
        sys.stderr.write(f"check_tool_config: {error}\n")
    if not errors:
        sys.stdout.write("check_tool_config: backend tool configuration is within policy\n")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
