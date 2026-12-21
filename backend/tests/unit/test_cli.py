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


@pytest.mark.parametrize("arguments", [[], ["unknown"]])
def test_other_arguments_are_refused(arguments: list[str]) -> None:
    with pytest.raises(SystemExit) as error:
        cli.main(arguments)
    assert error.value.code == 2
