"""Console rules that need no database: what the audit log accepts, the texts, the forms."""

import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from pathlib import Path

import pytest

from app.admin import texts
from app.core.errors import AppError
from app.core.system.audit import (
    AuditAction,
    AuditTarget,
    Change,
    UnsafeAuditValueError,
    to_payload,
)
from app.modules.events.schemas import EventUpdate
from app.modules.membership.models import (
    MAX_ADMINS,
    AdminSession,
    CohortLockedError,
    ConsentRequiredError,
    InvalidMemberTransitionError,
    Member,
    MemberStatus,
    NotACoordinatorError,
    NotAnAdminError,
    RestoreWindowClosedError,
    Role,
    RoleNotAllowedError,
    SelfActionError,
    SuspensionReason,
)
from tests.helpers.membership import make_member

NOW = datetime(2026, 7, 1, 12, tzinfo=UTC)
ADMIN_APP = Path(texts.__file__).parent
TEXTS: dict[str, str] = json.loads((ADMIN_APP / "texts.pt-BR.json").read_text(encoding="utf-8"))


def change(**values: object) -> Change:
    return Change(AuditAction.EVENT_EDITED, AuditTarget.EVENT, uuid.uuid7(), after=values)


# --- audit log ----------------------------------------------------------------------------


def test_the_audit_log_takes_states_and_flags() -> None:
    values = change(status=MemberStatus.PENDING, is_test=True, message_number=7)
    assert to_payload(values) == {
        "after": {"status": "pending", "is_test": True, "message_number": 7}
    }


@pytest.mark.parametrize(
    "values",
    [
        {"phone": MemberStatus.PENDING},
        {"status": "+5511912345678"},
        {"status": None},
        {"is_test": -23.5},
        {"role": ["admin"]},
        {"role": {"name": "Maria"}},
    ],
)
def test_the_audit_log_refuses_everything_else(values: dict[str, object]) -> None:
    with pytest.raises(UnsafeAuditValueError) as error:
        to_payload(change(**values))
    assert not any(repr(value) in str(error.value) for value in values.values() if value)


def test_the_audit_log_names_changed_fields_only_if_it_knows_them() -> None:
    """Every field of an event can be named, and nothing else can."""
    edited = Change(AuditAction.EVENT_EDITED, AuditTarget.EVENT, None, fields=EVENT_FIELDS)
    assert to_payload(edited) == {"fields": sorted(EVENT_FIELDS)}
    with pytest.raises(UnsafeAuditValueError):
        to_payload(Change(AuditAction.EVENT_EDITED, AuditTarget.EVENT, None, fields=["Maria"]))


EVENT_FIELDS = {"title", "description", "starts_at", "ends_at", "venue_name", "venue_point"}


def test_every_field_of_an_event_is_known() -> None:
    assert {n for n in EventUpdate.model_fields if n not in ("lat", "lng", "venue")} <= EVENT_FIELDS


# --- texts --------------------------------------------------------------------------------


def used_keys() -> set[str]:
    sources = [*ADMIN_APP.rglob("*.html"), *ADMIN_APP.glob("*.py")]
    code = "\n".join(path.read_text(encoding="utf-8") for path in sources)
    return set(re.findall(r"""\bt\(["']([a-z_.]+)["']\)""", code))


def test_every_text_that_the_console_uses_exists() -> None:
    keys = used_keys()
    assert "member.approve" in keys, "the search works"
    assert keys - TEXTS.keys() == set()


def all_errors(base: type[AppError] = AppError) -> set[str]:
    return {base.code} | {code for sub in base.__subclasses__() for code in all_errors(sub)}


@pytest.mark.parametrize("prefix", [Role, MemberStatus, SuspensionReason, AuditAction])
def test_every_state_has_a_text(prefix: type[StrEnum]) -> None:
    name = {Role: "role", MemberStatus: "status", SuspensionReason: "suspension"}.get(
        prefix, "action"
    )
    # The console does not show purged accounts.
    shown = [item for item in prefix if item is not MemberStatus.PURGED]
    assert [item for item in shown if f"{name}.{item}" not in TEXTS] == []


def test_error_texts() -> None:
    assert texts.error_text("self-action") == TEXTS["error.self-action"]
    assert texts.error_text("something-else") == TEXTS["error.other"]
    written = {key.removeprefix("error.") for key in TEXTS if key.startswith("error.")}
    assert {"self-action", "too-many-admins", "cohort-locked"} <= written & all_errors()


# --- member rules -------------------------------------------------------------------------


def admin(is_test: bool = False) -> Member:
    member = make_member(NOW, role=Role.ADMIN)
    member.is_test = is_test
    return member


def coordinator(is_test: bool = False) -> Member:
    member = make_member(NOW, role=Role.COORDINATOR)
    member.is_test = is_test
    return member


@pytest.mark.parametrize(
    ("role", "is_test", "by", "error"),
    [
        (Role.MEMBER, False, coordinator(), None),
        (Role.MEMBER, True, coordinator(is_test=True), None),
        (Role.MEMBER, True, admin(), None),
        (Role.ADMIN, False, admin(), None),
        (Role.MEMBER, True, coordinator(), NotACoordinatorError),
        (Role.MEMBER, False, coordinator(is_test=True), NotACoordinatorError),
        (Role.MEMBER, False, admin(is_test=True), NotACoordinatorError),
        (Role.MEMBER, False, make_member(NOW), NotACoordinatorError),
        (Role.COORDINATOR, False, coordinator(), NotAnAdminError),
        (Role.ADMIN, False, coordinator(), NotAnAdminError),
        (Role.COORDINATOR, True, admin(is_test=True), NotAnAdminError),
    ],
)
def test_who_manages_whom(
    role: Role, is_test: bool, by: Member, error: type[AppError] | None
) -> None:
    member = make_member(NOW, role=role)
    member.is_test = is_test
    if error is None:
        member.check_managed_by(by)
    else:
        with pytest.raises(error):
            member.check_managed_by(by)


def test_nobody_manages_themselves() -> None:
    by = admin()
    for act in (
        lambda: by.check_managed_by(by),
        lambda: by.reject(by, NOW),
        lambda: by.reset_to_pending(by, NOW),
        lambda: by.change_role(Role.MEMBER, by),
        lambda: by.check_cohort_change(by),
    ):
        with pytest.raises(SelfActionError):
            act()


def test_reject_and_reset() -> None:
    member, later = make_member(NOW, MemberStatus.PENDING), NOW + timedelta(days=40)
    with pytest.raises(InvalidMemberTransitionError):
        member.reset_to_pending(coordinator(), later)
    member.reject(coordinator(), NOW)
    with pytest.raises(InvalidMemberTransitionError):
        member.reject(coordinator(), NOW)
    assert (member.status, member.rejected_at) == (MemberStatus.REJECTED, NOW)
    member.reset_to_pending(coordinator(), later)
    assert (member.status, member.pending_since) == (MemberStatus.PENDING, later)
    assert member.rejected_at is None


def test_a_rejected_account_expires_after_a_year() -> None:
    member = make_member(NOW, MemberStatus.REJECTED)
    year = timedelta(days=365)
    assert not member.expire(NOW + year - timedelta(seconds=1))
    assert member.expire(NOW + year)
    assert (member.status, member.purge_due_at) == (MemberStatus.DELETION_REQUESTED, NOW + year)
    with pytest.raises(RestoreWindowClosedError):
        member.restore(NOW + year)


def test_change_role() -> None:
    member = make_member(NOW)
    assert not member.change_role(Role.COORDINATOR, admin())
    assert member.change_role(Role.MEMBER, admin())
    with pytest.raises(InvalidMemberTransitionError):
        member.change_role(Role.MEMBER, admin())
    with pytest.raises(NotAnAdminError):
        member.change_role(Role.COORDINATOR, coordinator())
    # Taking a role away always works; giving one needs an approved member.
    suspended = make_member(NOW, MemberStatus.SUSPENDED, Role.COORDINATOR)
    with pytest.raises(RoleNotAllowedError):
        suspended.change_role(Role.ADMIN, admin())
    assert suspended.change_role(Role.MEMBER, admin())


def test_cohort_changes() -> None:
    make_member(NOW).check_cohort_change(admin())
    for member, by, error in (
        (make_member(NOW), coordinator(), NotAnAdminError),
        (admin(), admin(), CohortLockedError),
        (make_member(NOW, MemberStatus.PURGED), admin(), InvalidMemberTransitionError),
    ):
        with pytest.raises(error):
            member.check_cohort_change(by)


def test_the_first_admin() -> None:
    member = make_member(NOW, MemberStatus.PENDING)
    member.become_first_admin(NOW)
    assert (member.role, member.status, member.approved_at) == (
        Role.ADMIN,
        MemberStatus.APPROVED,
        NOW,
    )
    without_consent = make_member(NOW)
    without_consent.consents = []
    for refused, error in (
        (make_member(NOW, MemberStatus.PENDING, onboarded=False), RoleNotAllowedError),
        (coordinator(is_test=True), RoleNotAllowedError),
        (make_member(NOW, MemberStatus.SUSPENDED), InvalidMemberTransitionError),
        (without_consent, ConsentRequiredError),
    ):
        with pytest.raises(error):
            refused.become_first_admin(NOW)
        assert refused.role is not Role.ADMIN


def test_console_sessions() -> None:
    assert MAX_ADMINS == 3
    session = AdminSession.open(uuid.uuid7(), b"hash", NOW, NOW)
    assert session.is_live(NOW + timedelta(hours=11, minutes=59))
    assert not session.is_live(NOW + timedelta(hours=12))
    assert session.is_fresh(NOW + timedelta(minutes=5))
    assert not session.is_fresh(NOW + timedelta(minutes=5, seconds=1))
    session.authenticated_at = None
    assert not session.is_fresh(NOW)
    session.revoked_at = NOW
    assert not session.is_live(NOW)
