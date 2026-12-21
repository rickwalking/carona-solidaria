import uuid

import pytest

from app.core.scrub import REDACTED, is_sensitive_key, scrub, scrub_text

JWT = "eyJ" + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"


@pytest.mark.parametrize(
    "secret",
    [
        "+5511912345678",
        "+55 11 91234-5678",
        "+55 (11) 91234-5678",
        "(11) 91234-5678",
        "(11) 9 1234-5678",
        "11 9 1234 5678",
        "9 1234-5678",
        "11912345678",
        "5511912345678",
        "91234-5678",
        "1131234567",
        "maria.silva+app@example.com.br",
        "-23.550520,-46.633308",
        "-23.5, -46.6",
        "-23.55052",
        "POINT(-46.633308 -23.550520)",
        "0101000020E6100000B1E1E995B25147C0E3C798BB968C37C0",
        "lat=-23.5",
        "pickup_lat=-23.55",
        "lat -23.5",
        "-23.55 -46.63",
        '"longitude": -46',
        JWT,
        f"Bearer {JWT}",
        "Bearer abc.def-123",
        "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
        "refresh_token=abc123",
    ],
)
def test_personal_data_is_redacted_from_text(secret: str) -> None:
    scrubbed = scrub_text(f"value <{secret}> end")
    assert secret not in scrubbed
    assert REDACTED in scrubbed
    assert scrubbed.startswith("value <")
    assert scrubbed.endswith("> end")


def test_url_credentials_are_redacted() -> None:
    url = "postgresql+asyncpg://" + "carona_app:hunter2" + "@db:5432/carona"
    assert scrub_text(url) == f"postgresql+asyncpg://{REDACTED}db:5432/carona"


@pytest.mark.parametrize(
    "text",
    [
        "01934567-8901-7123-8456-119123456789",
        str(uuid.uuid7()),
        "2026-12-21T10:00:00.123456+00:00",
        "2026-12-21 10:00:00.123456",
        "took 12.3 ms, status 503, python 3.14.4",
        "/api/v1/offers/{offer_id}",
        "booking accepted",
    ],
)
def test_ids_and_plain_text_are_kept(text: str) -> None:
    assert scrub_text(text) == text


@pytest.mark.parametrize(
    "key",
    ["phone", "driver_phone", "driverPhone", "email", "lat", "pickup_point", "Authorization",
     "refresh_token", "Set-Cookie", "first_name", "database_password"],
)  # fmt: skip
def test_sensitive_keys(key: str) -> None:
    assert is_sensitive_key(key)


@pytest.mark.parametrize("key", ["status", "user_id", "platform", "queue", "template", "name"])
def test_ordinary_keys(key: str) -> None:
    assert not is_sensitive_key(key)


def test_nested_values() -> None:
    member_id = uuid.uuid7()
    assert scrub(
        {
            "member_id": member_id,
            "phone": 11912345678,
            "email": None,
            "items": [{"lat": -23.5}, "me@example.com"],
            "center": (-23.5, -46.6),
            "counts": [1, 2],
            "contact": 5511912345678,
            "position": {"x": -46.6333, "y": -23.5505},
            "track": [-23.5505, -46.6333, 10.0],
            "+5511912345678": True,
            "duration_ms": 12.3,
        }
    ) == {
        "member_id": member_id,
        "phone": REDACTED,
        "email": None,
        "items": [{"lat": REDACTED}, REDACTED],
        "center": REDACTED,
        "counts": [1, 2],
        "contact": REDACTED,
        "position": {"x": REDACTED, "y": REDACTED},
        "track": [REDACTED, REDACTED, 10.0],
        REDACTED: True,
        "duration_ms": 12.3,
    }
