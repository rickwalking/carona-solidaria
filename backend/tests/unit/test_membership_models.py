"""Member aggregate rules."""

from datetime import UTC, date, datetime

import pytest

from app.core.errors import AppError
from app.modules.membership.models import (
    REQUIRED_CONSENTS,
    BirthDate,
    ConsentKind,
    Member,
    MemberStatus,
    PhoneNumber,
    Role,
    SuspensionReason,
)
from tests.helpers.membership import make_member

NOW = datetime(2026, 12, 21, 15, tzinfo=UTC)
VERSIONS = dict.fromkeys(ConsentKind, "1")


@pytest.mark.parametrize("value", ["+5511912345678", "+552133334444"])
def test_phone_accepts_brazilian_numbers(value: str) -> None:
    phone = PhoneNumber(value)
    assert phone.value == value
    assert value not in repr(phone)


@pytest.mark.parametrize(
    "value",
    [
        "11912345678",
        "+5511812345678",
        "+5501912345678",
        "+551191234567",
        "+55119123456789",
        "+14155550123",
        "+5511912345678\n",
        "+55119\uff112345678",
        "",
    ],
)
def test_phone_rejects_everything_else(value: str) -> None:
    with pytest.raises(ValueError, match="not a Brazilian") as error:
        PhoneNumber(value)
    assert value == "" or value not in str(error.value)


@pytest.mark.parametrize(
    ("birth_date", "now", "age"),
    [
        (date(2008, 12, 21), NOW, 18),
        (date(2008, 12, 22), NOW, 17),
        # 02:00 UTC on the 22nd is still the 21st in São Paulo.
        (date(2008, 12, 22), datetime(2026, 12, 22, 2, tzinfo=UTC), 17),
        (date(2008, 12, 22), datetime(2026, 12, 22, 3, tzinfo=UTC), 18),
        (date(2008, 2, 29), datetime(2026, 2, 28, 15, tzinfo=UTC), 17),
        (date(2008, 2, 29), datetime(2026, 3, 1, 15, tzinfo=UTC), 18),
        (date(2030, 1, 1), NOW, -4),
    ],
)
def test_age(birth_date: date, now: datetime, age: int) -> None:
    assert BirthDate(birth_date).age_at(now) == age
    assert str(birth_date.year) not in repr(BirthDate(birth_date))


def coordinator(role: Role = Role.COORDINATOR) -> Member:
    return make_member(NOW, role=role)


@pytest.mark.parametrize("role", [Role.COORDINATOR, Role.ADMIN])
def test_a_coordinator_approves(role: Role) -> None:
    member, by = make_member(NOW, MemberStatus.PENDING), coordinator(role)
    member.approve(by, VERSIONS, NOW)
    assert member.status is MemberStatus.APPROVED
    assert (member.approved_by, member.approved_at) == (by.id, NOW)


def test_nobody_approves_themselves() -> None:
    member = make_member(NOW, MemberStatus.PENDING, Role.ADMIN)
    with pytest.raises(AppError, match="self-approval"):
        member.approve(member, VERSIONS, NOW)


@pytest.mark.parametrize(
    "by",
    [make_member(NOW), make_member(NOW, MemberStatus.PENDING, Role.COORDINATOR)],
    ids=["member", "unapproved-coordinator"],
)
def test_only_approved_coordinators_approve(by: Member) -> None:
    with pytest.raises(AppError, match="not-a-coordinator"):
        make_member(NOW, MemberStatus.PENDING).approve(by, VERSIONS, NOW)


@pytest.mark.parametrize("status", [s for s in MemberStatus if s is not MemberStatus.PENDING])
def test_only_pending_members_are_approved(status: MemberStatus) -> None:
    with pytest.raises(AppError, match="invalid-member-transition"):
        make_member(NOW, status).approve(coordinator(), VERSIONS, NOW)


def test_approval_needs_onboarding() -> None:
    member = make_member(NOW, MemberStatus.PENDING, onboarded=False)
    with pytest.raises(AppError, match="invalid-member-transition"):
        member.approve(coordinator(), VERSIONS, NOW)


@pytest.mark.parametrize("kind", sorted(REQUIRED_CONSENTS))
def test_approval_needs_every_required_consent_in_its_current_version(kind: ConsentKind) -> None:
    member = make_member(NOW, MemberStatus.PENDING)
    with pytest.raises(AppError, match="consent-required"):
        member.approve(coordinator(), VERSIONS | {kind: "2"}, NOW)
    member.withdraw_consent(kind, NOW)
    with pytest.raises(AppError, match="consent-required"):
        member.approve(coordinator(), VERSIONS, NOW)


@pytest.mark.parametrize("status", [s for s in MemberStatus if s is not MemberStatus.APPROVED])
def test_only_approved_members_are_suspended(status: MemberStatus) -> None:
    with pytest.raises(AppError, match="invalid-member-transition"):
        make_member(NOW, status).suspend(SuspensionReason.COORDINATOR)
