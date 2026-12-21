import pytest

from app.core.rate_limit import RateLimitedError, RateLimiter, client_key


class Time:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_sliding_window_per_key() -> None:
    time = Time()
    limiter = RateLimiter(limit=2, window=60, now=time)
    limiter.check("a")
    time.now += 30
    limiter.check("a")
    limiter.check("b")
    with pytest.raises(RateLimitedError):
        limiter.check("a")
    time.now += 30  # The first hit has left the window, the second has not.
    limiter.check("a")
    with pytest.raises(RateLimitedError):
        limiter.check("a")


def test_idle_clients_are_forgotten() -> None:
    time = Time()
    limiter = RateLimiter(limit=2, window=60, now=time)
    for number in range(100):
        limiter.check(str(number))
    time.now += 60
    limiter.check("new")
    assert set(limiter._hits) == {"new"}


@pytest.mark.parametrize(
    ("host", "key"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"),
        ("2001:db8:1:2::9", "2001:db8:1:2::/64"),
        (None, "unknown"),
        ("testclient", "unknown"),
    ],
)
def test_client_key(host: str | None, key: str) -> None:
    assert client_key(host) == key
