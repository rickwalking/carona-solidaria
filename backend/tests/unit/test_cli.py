import uuid

import pytest

from app import cli
from app.core.settings import WorkerSettings
from tests.helpers.settings import make_worker_settings


def test_replay_purges_is_a_command(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[WorkerSettings] = []

    async def replay(settings: WorkerSettings) -> None:
        calls.append(settings)

    monkeypatch.setattr(cli, "replay_purges", replay)
    monkeypatch.setattr(cli, "WorkerSettings", make_worker_settings)
    monkeypatch.setattr(cli, "configure_logging", lambda _level: None)
    cli.main(["replay-purges"])
    assert len(calls) == 1


@pytest.mark.parametrize(
    "arguments", [[], ["unknown"], ["create-admin", "--member-id", "x"], ["create-admin", "+55119"]]
)
def test_other_arguments_are_refused(arguments: list[str]) -> None:
    with pytest.raises(SystemExit) as error:
        cli.main(arguments)
    assert error.value.code == 2


@pytest.mark.parametrize("by_id", [True, False])
def test_create_admin(monkeypatch: pytest.MonkeyPatch, by_id: bool) -> None:
    member_id, calls = uuid.uuid7(), []

    async def create(_session: object, _clock: object, **who: object) -> uuid.UUID:
        calls.append(who)
        return member_id

    monkeypatch.setattr(cli, "create_first_admin", create)
    monkeypatch.setattr(cli, "ProcessSettings", make_worker_settings)
    monkeypatch.setattr(cli, "configure_logging", lambda _level: None)
    monkeypatch.setattr("builtins.input", lambda _prompt: " +5511912345678 ")
    cli.main(["create-admin", *(["--member-id", str(member_id)] if by_id else [])])
    assert calls == [
        {"member_id": member_id, "phone": None}
        if by_id
        else {"member_id": None, "phone": "+5511912345678"}
    ]
