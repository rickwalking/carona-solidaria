"""The purge ledger: names, the directory and the S3 requests."""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from app.core.purge_ledger import (
    PREFIX,
    DirectoryPurgeLedger,
    PurgeEntry,
    PurgeLedgerError,
    S3Bucket,
    S3PurgeLedger,
    build_purge_ledger,
    sign_request,
)
from tests.helpers.clock import FakeClock
from tests.helpers.settings import make_worker_settings, production_worker_values

NOW = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
BUCKET = S3Bucket("https://s3.test", "eu-test", "ledger", "id", "x" * 8)


def entry(minutes: int = 0) -> PurgeEntry:
    return PurgeEntry(uuid.uuid7(), NOW + timedelta(minutes=minutes, microseconds=7))


def test_an_entry_is_ids_only_and_its_name_holds_everything() -> None:
    one = entry()
    assert PurgeEntry.parse(one.name) == one
    body = one.body().decode()
    assert str(one.user_id) in body
    assert one.purged_at.isoformat() in body


@pytest.mark.parametrize(
    "name", ["", "x", "20260102T030405.000000Z_x.json", f"_{uuid.uuid4()}.json", ".DS_Store"]
)
def test_an_unreadable_ledger_is_an_error(name: str) -> None:
    with pytest.raises(PurgeLedgerError):
        PurgeEntry.parse(name)


async def test_directory(tmp_path: Path) -> None:
    ledger = DirectoryPurgeLedger(tmp_path / "new" / "ledger")
    assert await ledger.entries() == []
    later, first = entry(5), entry()
    for one in (later, first, first):
        await ledger.append(one)
    assert await ledger.entries() == [first, later]

    (tmp_path / "file").touch()
    with pytest.raises(PurgeLedgerError):
        await DirectoryPurgeLedger(tmp_path / "file").append(first)


@pytest.mark.parametrize(
    ("method", "path", "query", "headers", "body", "expected"),
    [
        (
            "PUT",
            "/ledger/purge-ledger/a_b.json",
            "",
            {"content-md5": "mZFLkyvTelC5g8XnyQrpOw=="},
            b"{}",
            "2a1232084bb22d42f15dcad03217e151f1ce2aba5c80a3b461bdefd49e16a7c9",
        ),
        (
            "GET",
            "/ledger/",
            "continuation-token=a%2Fb%3D&list-type=2&prefix=purge-ledger%2F",
            {},
            b"",
            "296f7a436067f4801ee5b6156da30488cb245f390776c1089eae571cdcb1d649",
        ),
    ],
)
def test_signature_matches_botocore(
    method: str, path: str, query: str, headers: dict[str, str], body: bytes, expected: str
) -> None:
    """The expected values come from botocore 1.x for the same requests."""
    signed = sign_request(BUCKET, method, path, query, headers | {"host": "s3.test"}, body, NOW)
    assert signed["authorization"].endswith(f"Signature={expected}")


def s3(handle: Callable[[httpx.Request], httpx.Response]) -> S3PurgeLedger:
    http = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    return S3PurgeLedger(http, FakeClock(NOW), BUCKET)


async def test_s3_append() -> None:
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200)

    one = entry()
    await s3(handle).append(one)
    (request,) = requests
    assert (request.method, str(request.url)) == (
        "PUT",
        f"https://s3.test/ledger/{PREFIX}{one.name}",
    )
    assert request.content == one.body()
    assert request.headers["content-md5"]


async def test_s3_lists_every_page() -> None:
    first, second = entry(), entry(1)
    tokens: list[str | None] = []

    def handle(request: httpx.Request) -> httpx.Response:
        token = request.url.params.get("continuation-token")
        tokens.append(token)
        assert request.url.params["prefix"] == PREFIX
        one, more = (second, False) if token else (first, True)
        following = "<NextContinuationToken>a/b=</NextContinuationToken>" if more else ""
        return httpx.Response(
            200,
            text=f"<ListBucketResult><IsTruncated>{str(more).lower()}</IsTruncated>{following}"
            f"<Contents><Key>{PREFIX}{one.name}</Key></Contents></ListBucketResult>",
        )

    assert await s3(handle).entries() == [first, second]
    assert tokens == [None, "a/b="]


def refuse(request: httpx.Request) -> httpx.Response:
    return httpx.Response(403)


def disconnect(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("no route", request=request)


@pytest.mark.parametrize("handle", [refuse, disconnect])
async def test_s3_failures(handle: Callable[[httpx.Request], httpx.Response]) -> None:
    with pytest.raises(PurgeLedgerError):
        await s3(handle).append(entry())
    with pytest.raises(PurgeLedgerError):
        await s3(handle).entries()


@pytest.mark.parametrize(
    "text",
    [
        "<html>welcome</html>",
        "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>",
    ],
)
async def test_an_incomplete_listing_is_an_error(text: str) -> None:
    """Else a replay would skip accounts without saying so."""
    with pytest.raises(PurgeLedgerError):
        await s3(lambda _request: httpx.Response(200, text=text)).entries()


async def test_the_bucket_is_used_when_configured() -> None:
    async with httpx.AsyncClient() as http:
        local = build_purge_ledger(make_worker_settings(), http, FakeClock())
        offsite = build_purge_ledger(
            make_worker_settings(**production_worker_values()), http, FakeClock()
        )
    assert isinstance(local, DirectoryPurgeLedger)
    assert isinstance(offsite, S3PurgeLedger)
