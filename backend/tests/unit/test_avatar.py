import uuid

import pytest

from app.shared.avatar import TILES, avatar_tile
from app.shared.ids import new_id


@pytest.mark.parametrize(
    ("member_id", "tile"),
    [
        ("00000000-0000-4000-8000-000000000001", 66),
        ("00000000-0000-4000-8000-000000000002", 79),
        ("3f2504e0-4f89-41d3-9a0c-0305e82c3301", 105),
    ],
)
def test_vectors_shared_with_the_app(member_id: str, tile: int) -> None:
    assert avatar_tile(uuid.UUID(member_id)) == tile


def test_every_tile_is_used() -> None:
    assert {avatar_tile(new_id()) for _ in range(20_000)} == set(range(TILES))
