import app


def test_package_exposes_semantic_version() -> None:
    major, minor, patch = app.__version__.split(".")
    assert all(part.isdigit() for part in (major, minor, patch))
