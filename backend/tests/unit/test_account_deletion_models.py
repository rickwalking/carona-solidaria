"""Rules of the deletion lifecycle, without a database."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.core.errors import AppError
from app.modules.membership.models import (
    MAX_STEP_ATTEMPTS,
    DeletionStep,
    Member,
    MemberStatus,
    PhoneNumber,
    StepStatus,
    SuspensionReason,
)
from tests.helpers.membership import make_member

NOW = datetime(2026, 3, 1, 12, tzinfo=UTC)
DAY = timedelta(days=1)
APPROVED, PENDING, SUSPENDED = (
    MemberStatus.APPROVED,
    MemberStatus.PENDING,
    MemberStatus.SUSPENDED,
)


def dates(member: Member) -> list[datetime | None]:
    return [member.deletion_requested_at, member.purge_due_at]


def personal(member: Member) -> list[object]:
    return [member.name, member.phone, member.birth_date, member.email]


def error_of(step: DeletionStep) -> str | None:
    return step.last_error


@pytest.mark.parametrize("status", [PENDING, APPROVED, MemberStatus.REJECTED])
def test_restoring_brings_the_earlier_status_back(status: MemberStatus) -> None:
    member = make_member(NOW, status)
    assert member.request_deletion(NOW)
    assert (member.status, member.standing) == (MemberStatus.DELETION_REQUESTED, status)
    assert dates(member) == [NOW, NOW + 30 * DAY]
    member.restore(NOW + 30 * DAY - timedelta(seconds=1))
    assert member.status is status
    assert dates(member) == [None, None]


def test_repeating_the_request_does_not_move_the_date() -> None:
    member = make_member(NOW)
    member.request_deletion(NOW)
    assert not member.request_deletion(NOW + 5 * DAY)
    assert member.purge_due_at == NOW + 30 * DAY
    assert member.standing is APPROVED


def test_no_restore_without_a_request_or_after_the_window() -> None:
    member = make_member(NOW)
    with pytest.raises(AppError, match="deletion-not-requested"):
        member.restore(NOW)
    member.request_deletion(NOW)
    with pytest.raises(AppError, match="restore-window-closed"):
        member.restore(NOW + 30 * DAY)
    assert member.status is MemberStatus.DELETION_REQUESTED


def test_a_suspension_survives_deletion_and_restore() -> None:
    member = make_member(NOW)
    member.suspend(SuspensionReason.COORDINATOR)
    member.request_deletion(NOW)
    member.restore(NOW)
    assert (member.status, member.suspension_reason) == (SUSPENDED, SuspensionReason.COORDINATOR)


def test_a_member_cannot_dodge_a_suspension_by_deleting_and_restoring() -> None:
    member = make_member(NOW)
    member.request_deletion(NOW)
    member.suspend(SuspensionReason.COORDINATOR)
    assert member.status is MemberStatus.DELETION_REQUESTED
    member.restore(NOW)
    assert member.status is SUSPENDED
    with pytest.raises(AppError, match="invalid-member-transition"):
        member.suspend(SuspensionReason.COORDINATOR)


def test_only_an_old_pending_account_expires_and_for_good() -> None:
    member = make_member(NOW, PENDING)
    assert not member.expire(NOW + 30 * DAY - timedelta(seconds=1))
    assert member.expire(NOW + 30 * DAY)
    with pytest.raises(AppError, match="restore-window-closed"):
        member.restore(NOW + 30 * DAY)
    assert not make_member(NOW, APPROVED).expire(NOW + 90 * DAY)
    assert not make_member(NOW, MemberStatus.REJECTED).expire(NOW + 90 * DAY)


def test_a_restored_pending_account_waits_again() -> None:
    member = make_member(NOW, PENDING)
    member.request_deletion(NOW + 10 * DAY)
    member.restore(NOW + 35 * DAY)
    assert not member.expire(NOW + 64 * DAY)
    assert member.expire(NOW + 65 * DAY)


def test_tombstone_has_no_personal_data() -> None:
    member = make_member(NOW)
    member.email = "maria@example.com"
    member.suspend(SuspensionReason.COORDINATOR)
    member.request_deletion(NOW)
    member.become_tombstone(NOW, None)
    assert personal(member) == [None] * 4
    assert (member.status, member.suspension_reason) == (MemberStatus.PURGED, None)
    with pytest.raises(AppError, match="invalid-member-transition"):
        member.request_deletion(NOW)


def test_the_profile_is_frozen_during_the_deletion() -> None:
    member = make_member(NOW)
    member.edit_profile("Ana Souza", None)
    member.edit_profile(None, PhoneNumber("+5521987654321"))
    assert (member.name, member.phone) == ("Ana Souza", "+5521987654321")
    member.request_deletion(NOW)
    with pytest.raises(AppError, match="deletion-requested"):
        member.edit_profile("Outra", None)
    with pytest.raises(AppError, match="not-onboarded"):
        make_member(NOW, PENDING, onboarded=False).edit_profile("Ana Souza", None)


def test_a_step_gives_up_after_eight_tries_over_48_hours() -> None:
    step, now, waits = DeletionStep.start(uuid.uuid7(), "x", NOW), NOW, []
    while step.status is StepStatus.PENDING:
        step.claim(now)
        step.fail("Error", now)
        waits.append(step.next_attempt_at - now)
        now = step.next_attempt_at
    assert step.attempts == MAX_STEP_ATTEMPTS == 8
    # The wait after the last try is never used.
    assert sum(waits[:-1], timedelta()) == timedelta(hours=48)
    assert error_of(step) == "Error"

    step.reopen(now)
    step.claim(now)
    step.succeed(now)
    assert [step.status, step.attempts, error_of(step)] == [StepStatus.DONE, 1, None]
