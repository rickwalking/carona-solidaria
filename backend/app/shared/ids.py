"""Identifiers: every primary key is a time-ordered UUIDv7."""

import uuid


def new_id() -> uuid.UUID:
    return uuid.uuid7()
