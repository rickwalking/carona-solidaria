import json
import logging
import uuid
from collections.abc import Iterator

import pytest

from app.core.logging import JsonFormatter, configure_logging, request_id_var


@pytest.fixture
def restore_logging() -> Iterator[None]:
    root = logging.root
    handlers, level = root.handlers[:], root.level
    yield
    root.handlers[:] = handlers
    root.setLevel(level)
    logging.getLogger("uvicorn.access").disabled = False


@pytest.mark.usefixtures("restore_logging")
def test_logs_are_scrubbed_json_with_the_request_id(capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging("INFO")
    member_id = uuid.uuid7()
    token = request_id_var.set("req-1")
    try:
        logging.getLogger("uvicorn.error").info(
            "call %s", "+5511912345678", extra={"member_id": member_id, "email": "a@b.co"}
        )
    finally:
        request_id_var.reset(token)
    logging.getLogger("uvicorn.access").info("GET /x?lat=-23.5")
    logging.getLogger("app").debug("below the level")

    (line,) = capsys.readouterr().out.splitlines()
    entry = json.loads(line)
    assert entry.pop("timestamp").endswith("+00:00")
    assert entry == {
        "level": "INFO",
        "logger": "uvicorn.error",
        "message": "call [redacted]",
        "request_id": "req-1",
        "member_id": str(member_id),
        "email": "[redacted]",
    }


def test_exceptions_log_types_and_stack_but_no_message() -> None:
    try:
        try:
            raise ValueError("Key (name)=(Maria) already exists")
        except ValueError as cause:
            raise RuntimeError("Maria again") from cause
    except RuntimeError as exc:
        record = logging.makeLogRecord({"msg": "failed", "exc_info": (type(exc), exc, None)})
    line = JsonFormatter().format(record)
    assert "Maria" not in line
    chain = json.loads(line)["exception"]
    assert [item["type"] for item in chain] == ["builtins.RuntimeError", "builtins.ValueError"]
    assert "test_logging.py" in chain[0]["stack"][0]
