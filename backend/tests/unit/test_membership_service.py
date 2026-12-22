"""Sessions, onboarding and consents, over an in-memory repository."""

import logging
import uuid
from datetime import date, timedelta
from typing import Any

import pytest

from app.core.errors import AppError
from app.core.identity import Provider, SsoCredentials
from app.core.settings import ConsentVersions
from app.modules.membership.models import (
    REQUIRED_CONSENTS,
    ConsentKind,
    Identity,
    Member,
    MemberStatus,
    Role,
    SuspensionReason,
)
from app.modules.membership.schemas import OnboardingCreate, SessionRead
from app.modules.membership.service import CheckReturningMember, MembershipService
from app.shared.clock import local_date
from tests.helpers.clock import FakeClock
from tests.helpers.membership import FakeRepository, make_member
from tests.helpers.providers import (
    CODE,
    NONCE,
    FakeProviders,
    apple_claims,
    google_claims,
    make_auth,
    sign,
)

APPROVED, SUSPENDED = MemberStatus.APPROVED, MemberStatus.SUSPENDED


class World:
    def __init__(self, *members: Member, **versions: str) -> None:
        self.clock, self.providers = FakeClock(), FakeProviders()
        self.repository = FakeRepository(*members)
        self.auth = make_auth(self.providers, self.clock)
        self.service = MembershipService(self.repository, self.auth, ConsentVersions(**versions))

    async def google(self, **claims: Any) -> SessionRead:
        credentials = SsoCredentials(sign(google_claims(**claims)))
        return await self.service.sign_in(Provider.GOOGLE, credentials)

    async def member_of(self, session: SessionRead) -> Member:
        current = await self.service.authenticate(session.access_token)
        return self.repository.members[current.id]

    def live_tokens(self) -> int:
        return sum(token.revoked_at is None for token in self.repository.tokens)


def onboarding(**overrides: Any) -> OnboardingCreate:
    values: dict[str, Any] = {
        "name": "  Maria Silva ",
        "phone": "+5511912345678",
        "birth_date": date(1990, 5, 20),
        "consents": [{"kind": kind, "version": "1"} for kind in REQUIRED_CONSENTS],
    }
    return OnboardingCreate.model_validate(values | overrides)


# --- sign-in ----------------------------------------------------------------------------


async def test_first_sign_in_creates_a_pending_member() -> None:
    world = World()
    session = await world.google()
    member = await world.member_of(session)
    assert (member.status, member.email) == (MemberStatus.PENDING, "maria@example.com")
    assert session.needs_onboarding
    assert session.expires_in == 900
    (token,) = world.repository.tokens
    assert session.refresh_token.encode() not in token.token_hash
    assert token.expires_at - token.created_at == timedelta(days=30)
    # The worker compares the new account with reported purged members (CS-010).
    (check,) = world.repository.messages
    assert isinstance(check, CheckReturningMember)
    assert check.member_id == member.id
    await world.google()
    assert len(world.repository.messages) == 1, "only a new account is compared"


async def test_same_subject_is_the_same_member_and_email_never_links_accounts() -> None:
    world = World()
    first = await world.member_of(await world.google())
    assert await world.member_of(await world.google(email="new@example.com")) is first
    assert await world.member_of(await world.google(sub="subject-2")) is not first
    assert len({token.family_id for token in world.repository.tokens}) == 3


async def test_apple_token_is_stored_and_replaced_only_by_a_new_one() -> None:
    world = World()
    credentials = SsoCredentials(sign(apple_claims()), NONCE, CODE)
    await world.service.sign_in(Provider.APPLE, credentials)
    (identity,) = world.repository.identities
    first = identity.apple_refresh_token_enc
    assert first
    await world.service.sign_in(Provider.APPLE, credentials)
    assert identity.apple_refresh_token_enc not in (None, first)


async def test_concurrent_first_sign_ins_end_in_one_member() -> None:
    world = World()
    winner = Member.sign_up(None, world.clock.now())
    identity = Identity(provider=Provider.GOOGLE, subject="subject-1")
    world.repository.concurrent_sign_up = (winner, identity)
    assert await world.member_of(await world.google()) is winner
    assert world.repository.messages == [], "the winner's sign-in publishes the check"


async def test_provider_without_credentials_is_unavailable() -> None:
    world = World()
    world.service._auth = make_auth(
        world.providers,
        google_web_client_id=None,
        google_ios_client_id=None,
        google_android_client_ids=[],
    )
    with pytest.raises(AppError, match="provider-unavailable"):
        await world.google()


async def test_sign_in_never_revives_an_account_purged_meanwhile() -> None:
    world = World()
    member = await world.member_of(await world.google())
    member.status = MemberStatus.PURGED  # After the identity was read, before the lock.
    saved = world.repository.saved
    with pytest.raises(AppError, match="not-authenticated"):
        await world.google()
    assert (len(world.repository.tokens), world.repository.saved) == (1, saved)
    with pytest.raises(AppError, match="member-not-found"):
        await world.service.onboard(member.id, onboarding())


async def test_apple_sign_in_during_a_deletion_plans_another_revoke() -> None:
    world = World()
    credentials = SsoCredentials(sign(apple_claims()), NONCE, CODE)
    member = await world.member_of(await world.service.sign_in(Provider.APPLE, credentials))
    assert world.repository.steps == {}
    member.request_deletion(world.clock.now())
    await world.service.sign_in(Provider.APPLE, credentials)
    (step,) = world.repository.steps.values()
    assert (step.member_id, step.step) == (member.id, "membership.apple")
    assert step.next_attempt_at == world.clock.now() + timedelta(hours=1)


# --- refresh ----------------------------------------------------------------------------


async def test_refresh_rotates_within_the_family() -> None:
    world = World()
    first = await world.google()
    second = await world.service.refresh(first.refresh_token)
    assert second.refresh_token != first.refresh_token
    old, new = world.repository.tokens
    assert old.family_id == new.family_id
    assert (old.revoked_at is None, new.revoked_at is None) == (False, True)
    await world.service.refresh(second.refresh_token)


async def test_reuse_revokes_the_whole_family(caplog: pytest.LogCaptureFixture) -> None:
    world = World()
    other_device = await world.google()
    first = await world.google()
    second = await world.service.refresh(first.refresh_token)
    saved = world.repository.saved

    with (
        caplog.at_level(logging.WARNING),
        pytest.raises(AppError, match="invalid-refresh-token"),
    ):
        await world.service.refresh(first.refresh_token)
    assert world.repository.saved == saved + 1  # Persisted, although the request fails.
    assert "refresh token family revoked" in caplog.text
    with pytest.raises(AppError, match="invalid-refresh-token"):
        await world.service.refresh(second.refresh_token)
    await world.service.refresh(other_device.refresh_token)


async def test_refresh_token_expires_after_thirty_days() -> None:
    world = World()
    session = await world.google()
    world.clock.advance(timedelta(days=30))
    with pytest.raises(AppError, match="invalid-refresh-token"):
        await world.service.refresh(session.refresh_token)


@pytest.mark.parametrize("token", ["", "unknown", "não-ascii"])
async def test_unknown_refresh_token(token: str) -> None:
    with pytest.raises(AppError, match="invalid-refresh-token") as error:
        await World().service.refresh(token)
    assert error.value.status == 401


@pytest.mark.parametrize("status", [SUSPENDED, MemberStatus.PURGED])
async def test_refresh_is_refused_by_status(status: MemberStatus) -> None:
    world = World()
    session = await world.google()
    (await world.member_of(session)).status = status
    with pytest.raises(AppError, match="invalid-refresh-token"):
        await world.service.refresh(session.refresh_token)
    assert world.live_tokens() == 0


async def test_sign_out_revokes_only_this_device() -> None:
    world = World()
    here, there = await world.google(), await world.google()
    await world.service.sign_out(await world.service.authenticate(here.access_token))
    with pytest.raises(AppError, match="invalid-refresh-token"):
        await world.service.refresh(here.refresh_token)
    await world.service.refresh(there.refresh_token)


async def test_purged_or_missing_members_are_not_authenticated() -> None:
    world = World()
    session = await world.google()
    member = await world.member_of(session)
    member.status = MemberStatus.PURGED
    with pytest.raises(AppError, match="not-authenticated"):
        await world.service.authenticate(session.access_token)
    del world.repository.members[member.id]
    with pytest.raises(AppError, match="not-authenticated"):
        await world.service.authenticate(session.access_token)
    with pytest.raises(AppError, match="member-not-found"):
        await world.service.get_profile(member.id)
    with pytest.raises(AppError, match="member-not-found"):
        await world.service.suspend(uuid.uuid7(), by=member.id)


# --- onboarding -------------------------------------------------------------------------


async def test_onboarding_records_each_consent() -> None:
    world = World()
    member = await world.member_of(await world.google())
    profile = await world.service.onboard(member.id, onboarding())
    assert (profile.name, profile.status) == ("Maria Silva", MemberStatus.PENDING)
    assert not profile.needs_onboarding
    assert {c.kind for c in profile.consents if c.active} == REQUIRED_CONSENTS
    assert {c.accepted_at for c in profile.consents if c.active} == {world.clock.now()}
    assert {c.version for c in profile.consents if c.active} == {"1"}
    with pytest.raises(AppError, match="already-onboarded"):
        await world.service.onboard(member.id, onboarding())


def test_required_consents() -> None:
    assert sorted(REQUIRED_CONSENTS) == ["church_membership", "location", "privacy", "terms"]


async def test_onboarding_on_the_eighteenth_birthday() -> None:
    world = World()
    member = await world.member_of(await world.google())
    today = local_date(world.clock.now())
    # Someone born on 29 February comes of age on 1 March of a common year.
    birth_date = date(today.year - 18, today.month, min(today.day, 28))
    profile = await world.service.onboard(member.id, onboarding(birth_date=birth_date))
    assert profile.birth_date == birth_date


@pytest.mark.parametrize("missing", sorted(REQUIRED_CONSENTS))
async def test_onboarding_needs_every_required_consent(missing: ConsentKind) -> None:
    world = World()
    member = await world.member_of(await world.google())
    saved = world.repository.saved
    consents = [{"kind": k, "version": "1"} for k in ConsentKind if k is not missing]
    with pytest.raises(AppError, match="consents-missing"):
        await world.service.onboard(member.id, onboarding(consents=consents))
    assert world.repository.saved == saved
    assert not member.is_onboarded


async def test_onboarding_refuses_minors_and_outdated_versions() -> None:
    world = World(terms="2")
    member = await world.member_of(await world.google())
    today = world.clock.now().date()
    minor = onboarding(birth_date=today.replace(year=today.year - 17, day=1))
    with pytest.raises(AppError, match="age-below-minimum") as error:
        await world.service.onboard(member.id, minor)
    assert error.value.status == 422
    with pytest.raises(AppError, match="consent-version-outdated"):
        await world.service.onboard(member.id, onboarding())
    assert member.birth_date is None


# --- consents ---------------------------------------------------------------------------


async def test_consent_history_is_kept() -> None:
    world = World(member := make_member(FakeClock().now()), analytics="2")
    analytics = ConsentKind.ANALYTICS
    with pytest.raises(AppError, match="consent-version-outdated"):
        await world.service.grant_consent(member.id, analytics, "1")

    granted = await world.service.grant_consent(member.id, analytics, "2")
    world.clock.advance(timedelta(minutes=1))
    assert await world.service.grant_consent(member.id, analytics, "2") == granted  # Idempotent.
    await world.service.withdraw_consent(member.id, analytics)
    withdrawn = (await world.service.get_profile(member.id)).consents[-1]
    assert (withdrawn.active, withdrawn.version) == (False, "2")
    assert withdrawn.revoked_at == world.clock.now()
    await world.service.withdraw_consent(member.id, analytics)

    world.service._versions[analytics] = "3"
    await world.service.grant_consent(member.id, analytics, "3")
    history = [(c.version, c.revoked_at is None) for c in member.consents if c.kind is analytics]
    assert history == [("2", False), ("3", True)]
    assert member.status is APPROVED


async def test_accepting_a_new_version_closes_the_old_one() -> None:
    world = World(member := make_member(FakeClock().now()), terms="2")
    await world.service.grant_consent(member.id, ConsentKind.TERMS, "2")
    terms = [(c.version, c.revoked_at is None) for c in member.consents if c.kind == "terms"]
    assert terms == [("1", False), ("2", True)]


async def test_withdrawing_church_membership_suspends_and_ends_every_session() -> None:
    world = World()
    first, second = await world.google(), await world.google()
    member = await world.member_of(first)
    await world.service.onboard(member.id, onboarding())
    member.status = APPROVED
    world.repository.messages.clear()  # The first sign-in's `CheckReturningMember`.

    await world.service.withdraw_consent(member.id, ConsentKind.CHURCH_MEMBERSHIP)
    assert (member.status, member.suspension_reason) == (
        SUSPENDED,
        SuspensionReason.CONSENT_WITHDRAWN,
    )
    # The rides are cancelled by whoever handles this message.
    assert [type(m).__name__ for m in world.repository.messages] == ["MemberSuspended"]
    for session in (first, second):
        with pytest.raises(AppError, match="invalid-refresh-token"):
            await world.service.refresh(session.refresh_token)

    await world.service.grant_consent(member.id, ConsentKind.CHURCH_MEMBERSHIP, "1")
    assert (member.status, member.suspension_reason) == (
        SUSPENDED,
        SuspensionReason.CONSENT_WITHDRAWN,
    )


async def test_a_coordinators_suspension_is_not_relabelled_by_the_member() -> None:
    now = FakeClock().now()
    member, coordinator = make_member(now), make_member(now, role=Role.COORDINATOR)
    world = World(member, coordinator)
    await world.service.suspend(member.id, by=coordinator.id)
    await world.service.withdraw_consent(member.id, ConsentKind.CHURCH_MEMBERSHIP)
    assert member.suspension_reason is SuspensionReason.COORDINATOR


@pytest.mark.parametrize("status", [MemberStatus.PENDING, MemberStatus.REJECTED])
async def test_withdrawing_church_membership_keeps_an_unapproved_status(
    status: MemberStatus,
) -> None:
    world = World(member := make_member(FakeClock().now(), status))
    await world.service.withdraw_consent(member.id, ConsentKind.CHURCH_MEMBERSHIP)
    assert (member.status, member.suspension_reason) == (status, None)


@pytest.mark.parametrize("kind", [ConsentKind.TERMS, ConsentKind.PRIVACY, ConsentKind.LOCATION])
async def test_other_required_consents_keep_the_status(kind: ConsentKind) -> None:
    world = World(member := make_member(FakeClock().now()))
    await world.service.withdraw_consent(member.id, kind)
    assert member.status is APPROVED
    assert member.missing_consents == {kind}


async def test_approve_locks_both_members_in_id_order() -> None:
    now = FakeClock().now()
    first, second = make_member(now, role=Role.COORDINATOR), make_member(now, MemberStatus.PENDING)
    world = World(first, second)
    await world.service.approve(second.id, by=first.id)
    assert second.status is APPROVED
    assert world.repository.locked == sorted([first.id, second.id])


async def test_only_a_coordinator_lifts_a_consent_suspension() -> None:
    now = FakeClock().now()
    member, coordinator = make_member(now), make_member(now, role=Role.COORDINATOR)
    world = World(member, coordinator)
    kind = ConsentKind.CHURCH_MEMBERSHIP
    await world.service.withdraw_consent(member.id, kind)
    with pytest.raises(AppError, match="consent-required"):
        await world.service.reactivate(member.id, by=coordinator.id)
    await world.service.grant_consent(member.id, kind, "1")
    with pytest.raises(AppError, match="self-approval"):
        await world.service.reactivate(member.id, by=member.id)
    await world.service.reactivate(member.id, by=coordinator.id)
    assert (member.status, member.suspension_reason) == (APPROVED, None)
    with pytest.raises(AppError, match="invalid-member-transition"):
        await world.service.reactivate(member.id, by=coordinator.id)
