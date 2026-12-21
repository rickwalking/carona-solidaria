"""The purge ledger: which accounts were purged, and when (ADR 0009).

It lives outside the database, so restoring a backup cannot roll it back; `app.cli
replay-purges` then purges those accounts again. Entries are ids only, one object each, and
are never changed. The object's name says everything, so listing is enough to read it.
"""

import asyncio
import base64
import hashlib
import hmac
import json
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from http import HTTPStatus
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import httpx

from app.core.settings import WorkerSettings
from app.shared.clock import Clock

PREFIX = "purge-ledger/"
TIMEOUT_SECONDS = 10
_TIME_FORMAT = "%Y%m%dT%H%M%S.%fZ"


class PurgeLedgerError(Exception):
    """The ledger could not be written or read. Nothing may be purged without it."""


@dataclass(frozen=True, slots=True)
class PurgeEntry:
    user_id: uuid.UUID
    purged_at: datetime

    @property
    def name(self) -> str:
        return f"{self.purged_at.astimezone(UTC).strftime(_TIME_FORMAT)}_{self.user_id}.json"

    @classmethod
    def parse(cls, name: str) -> PurgeEntry:
        try:
            purged_at, _, user_id = name.removesuffix(".json").partition("_")
            entry = cls(
                uuid.UUID(user_id), datetime.strptime(purged_at, _TIME_FORMAT).replace(tzinfo=UTC)
            )
        except ValueError as exc:
            raise PurgeLedgerError from exc
        if entry.name != name:
            raise PurgeLedgerError
        return entry

    def body(self) -> bytes:
        entry = {"user_id": str(self.user_id), "purged_at": self.purged_at.isoformat()}
        return json.dumps(entry).encode()


class PurgeLedger(Protocol):
    async def append(self, entry: PurgeEntry) -> None:
        """Returns once the entry is stored. Repeating it is harmless."""
        ...

    async def entries(self) -> list[PurgeEntry]:
        """Every entry, oldest first."""
        ...


class DirectoryPurgeLedger:
    """Development and tests: one file per entry."""

    def __init__(self, directory: Path) -> None:
        self._directory = directory

    async def append(self, entry: PurgeEntry) -> None:
        await asyncio.to_thread(self._write, entry)

    async def entries(self) -> list[PurgeEntry]:
        return await asyncio.to_thread(self._read)

    def _write(self, entry: PurgeEntry) -> None:
        try:
            self._directory.mkdir(parents=True, exist_ok=True)
            (self._directory / entry.name).write_bytes(entry.body())
        except OSError as exc:
            raise PurgeLedgerError from exc

    def _read(self) -> list[PurgeEntry]:
        return [PurgeEntry.parse(path.name) for path in sorted(self._directory.glob("*"))]


@dataclass(frozen=True, slots=True)
class S3Bucket:
    endpoint: str
    region: str
    name: str
    access_key_id: str
    secret_access_key: str


class S3PurgeLedger:
    """An S3-compatible bucket. Object lock is a setting of the bucket (60 days, CS-013)."""

    def __init__(self, http: httpx.AsyncClient, clock: Clock, bucket: S3Bucket) -> None:
        self._http, self._clock, self._bucket = http, clock, bucket

    async def append(self, entry: PurgeEntry) -> None:
        await self._request("PUT", PREFIX + entry.name, {}, entry.body())

    async def entries(self) -> list[PurgeEntry]:
        names: list[str] = []
        query = {"list-type": "2", "prefix": PREFIX}
        while True:
            page = (await self._request("GET", "", query)).text
            if "<ListBucketResult" not in page:
                raise PurgeLedgerError
            # Our names need no XML escaping, so there is nothing to parse but the tags.
            names += re.findall(r"<Key>([^<]*)</Key>", page)
            if "<IsTruncated>true</IsTruncated>" not in page:
                break
            token = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", page)
            if token is None:
                raise PurgeLedgerError
            query["continuation-token"] = token[1]
        return [PurgeEntry.parse(name.removeprefix(PREFIX)) for name in sorted(names)]

    async def _request(
        self, method: str, key: str, query: dict[str, str], body: bytes = b""
    ) -> httpx.Response:
        path = "/" + quote(f"{self._bucket.name}/{key}")
        # Sorted and encoded as the signature needs it.
        query_string = "&".join(f"{k}={quote(v, safe='')}" for k, v in sorted(query.items()))
        url = httpx.URL(self._bucket.endpoint).copy_with(
            raw_path=f"{path}?{query_string}".rstrip("?").encode()
        )
        headers = {"host": url.netloc.decode()}
        if body:
            # Object lock refuses a write without it.
            md5 = hashlib.md5(body, usedforsecurity=False).digest()
            headers["content-md5"] = base64.b64encode(md5).decode()
        headers = sign_request(
            self._bucket, method, path, query_string, headers, body, self._clock.now()
        )
        try:
            async with asyncio.timeout(TIMEOUT_SECONDS):
                response = await self._http.request(method, url, headers=headers, content=body)
        except (httpx.HTTPError, TimeoutError) as exc:
            raise PurgeLedgerError from exc
        if response.status_code != HTTPStatus.OK:
            raise PurgeLedgerError
        return response


def sign_request(
    bucket: S3Bucket,
    method: str,
    path: str,
    query: str,
    headers: dict[str, str],
    body: bytes,
    now: datetime,
) -> dict[str, str]:
    """AWS Signature Version 4. `headers` have lowercase names; returns them signed."""
    timestamp = now.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    payload_hash = hashlib.sha256(body).hexdigest()
    headers = headers | {"x-amz-content-sha256": payload_hash, "x-amz-date": timestamp}
    signed = ";".join(sorted(headers))
    canonical = "\n".join(
        [
            method,
            path,
            query,
            *(f"{name}:{headers[name].strip()}" for name in sorted(headers)),
            "",
            signed,
            payload_hash,
        ]
    )
    scope = f"{timestamp[:8]}/{bucket.region}/s3/aws4_request"
    digest = hashlib.sha256(canonical.encode()).hexdigest()
    to_sign = f"AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{digest}"
    key = f"AWS4{bucket.secret_access_key}".encode()
    for part in scope.split("/"):
        key = hmac.digest(key, part.encode(), "sha256")
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    return headers | {
        "authorization": f"AWS4-HMAC-SHA256 Credential={bucket.access_key_id}/{scope},"
        f"SignedHeaders={signed},Signature={signature}"
    }


def build_purge_ledger(
    settings: WorkerSettings, http: httpx.AsyncClient, clock: Clock
) -> PurgeLedger:
    """The bucket when it is configured. `WorkerSettings` requires it in production."""
    if (
        settings.purge_ledger_s3_endpoint
        and settings.purge_ledger_s3_region
        and settings.purge_ledger_s3_bucket
        and settings.purge_ledger_s3_access_key_id
        and settings.purge_ledger_s3_secret_access_key
    ):
        return S3PurgeLedger(
            http,
            clock,
            S3Bucket(
                str(settings.purge_ledger_s3_endpoint),
                settings.purge_ledger_s3_region,
                settings.purge_ledger_s3_bucket,
                settings.purge_ledger_s3_access_key_id.get_secret_value(),
                settings.purge_ledger_s3_secret_access_key.get_secret_value(),
            ),
        )
    return DirectoryPurgeLedger(settings.purge_ledger_dir)
