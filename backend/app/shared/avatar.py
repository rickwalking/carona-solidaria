"""Which picture stands for a member. Clients get the number, so they do not need the id."""

import uuid

TILES = 168
_MASK = 0xFFFFFFFF


def avatar_tile(member_id: uuid.UUID) -> int:
    """32-bit FNV-1a of the id's text, folded once, into `0..TILES - 1`. The app must
    draw the member's own tile with this same function, so it must never change."""
    value = 2166136261
    for byte in str(member_id).encode():
        value = ((value ^ byte) * 16777619) & _MASK
    value ^= value >> 15
    return value % TILES
