"""An in-memory membership repository and ready-made members for unit tests."""

import uuid
from collections.abc import Iterable
from datetime import date, datetime

from app.core.identity import Provider
from app.modules.membership.models import (
    REQUIRED_CONSENTS,
    Consent,
    DeletionStep,
    Identity,
    Member,
    MemberStatus,
    RefreshToken,
    Role,
)
from app.shared.events import Message
from app.shared.ids import new_id


def make_member(
    now: datetime,
    status: MemberStatus = MemberStatus.APPROVED,
    role: Role = Role.MEMBER,
    onboarded: bool = True,
) -> Member:
    member = Member(id=new_id(), status=status, role=role, is_test=False, pending_since=now)
    if status is MemberStatus.REJECTED:
        member.rejected_at = now
    if onboarded:
        member.name, member.phone = "Maria Silva", "+5511912345678"
        member.birth_date = date(1990, 5, 20)
        member.consents = [Consent(kind=k, version="1", accepted_at=now) for k in REQUIRED_CONSENTS]
    return member


class FakeRepository:
    """`saved` counts commits, so tests can tell a persisted change from a lost one."""

    def __init__(self, *members: Member) -> None:
        self.members = {member.id: member for member in members}
        self.identities: list[Identity] = []
        self.tokens: list[RefreshToken] = []
        self.locked: list[uuid.UUID] = []
        self.steps: dict[tuple[uuid.UUID, str], DeletionStep] = {}
        self.saved = 0
        self.messages: list[Message] = []
        self.concurrent_sign_up: tuple[Member, Identity] | None = None

    async def commit(self) -> None:
        self.saved += 1

    async def publish(self, messages: Iterable[Message]) -> None:
        self.messages += messages

    async def flush(self) -> None:
        live = [token.family_id for token in self.tokens if token.revoked_at is None]
        assert len(live) == len(set(live)), "two live tokens in one family"

    async def get_member(self, member_id: uuid.UUID) -> Member | None:
        return self.members.get(member_id)

    async def lock_member(self, member_id: uuid.UUID) -> Member | None:
        self.locked.append(member_id)
        return self.members.get(member_id)

    async def find_identity(self, provider: Provider, subject: str) -> Identity | None:
        return next(
            (i for i in self.identities if (i.provider, i.subject) == (provider, subject)), None
        )

    async def add_member(self, member: Member, identity: Identity) -> bool:
        created = self.concurrent_sign_up is None
        member, identity = self.concurrent_sign_up or (member, identity)
        member.id = identity.user_id = member.id or new_id()
        self.members[member.id] = member
        self.identities.append(identity)
        return created

    def add_refresh_token(self, token: RefreshToken) -> None:
        self.tokens.append(token)

    async def find_refresh_token(self, token_hash: bytes) -> RefreshToken | None:
        return next((t for t in self.tokens if t.token_hash == token_hash), None)

    async def add_steps(self, steps: list[DeletionStep]) -> None:
        self.steps |= {(step.member_id, step.step): step for step in steps}

    async def lock_step(self, member_id: uuid.UUID, step: str) -> DeletionStep | None:
        return self.steps.get((member_id, step))

    async def revoke_family(self, family_id: uuid.UUID, now: datetime) -> bool:
        return self._revoke([t for t in self.tokens if t.family_id == family_id], now)

    async def revoke_all_sessions(self, member_id: uuid.UUID, now: datetime) -> None:
        self._revoke([t for t in self.tokens if t.user_id == member_id], now)

    @staticmethod
    def _revoke(tokens: list[RefreshToken], now: datetime) -> bool:
        live = [token for token in tokens if token.revoked_at is None]
        for token in live:
            token.revoked_at = now
        return bool(live)
