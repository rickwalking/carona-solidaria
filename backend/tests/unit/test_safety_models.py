"""Blocks, reports and audit entries, without a database (CS-010)."""

from datetime import UTC, datetime, timedelta

import pytest

from app.core.errors import AppError
from app.modules.membership.events import MemberBlockedMember, MemberReported
from app.modules.membership.models import (
    RECOGNIZING,
    REPORTS_PER_DAY,
    MemberBlock,
    MemberReport,
    ReportReason,
    ReportStatus,
    Role,
)
from app.shared.ids import new_id
from tests.helpers.membership import make_member

NOW = datetime(2026, 12, 22, 15, tzinfo=UTC)


def test_a_block_tells_caronas_who_blocked_whom() -> None:
    blocker, blocked = new_id(), new_id()
    block = MemberBlock.between(blocker, blocked, NOW)
    assert (block.blocker_id, block.blocked_id, block.created_at) == (blocker, blocked, NOW)
    (event,) = block.pull_events()
    assert isinstance(event, MemberBlockedMember)
    assert (event.blocker_id, event.blocked_id) == (blocker, blocked)


def test_nobody_blocks_themselves() -> None:
    member = new_id()
    with pytest.raises(AppError, match="self-block"):
        MemberBlock.between(member, member, NOW)


def file(filed_today: int = 0) -> MemberReport:
    return MemberReport.file(
        make_member(NOW),
        make_member(NOW),
        booking_id=new_id(),
        reason=ReportReason.HARASSMENT,
        details="Ficou insistindo",
        filed_today=filed_today,
        now=NOW,
    )


def test_a_report_is_open_and_tells_coordinators() -> None:
    report = file()
    assert (report.status, report.reviewed_by, report.reviewed_at) == (
        ReportStatus.OPEN,
        None,
        None,
    )
    assert report.is_test is False
    (event,) = report.pull_events()
    assert isinstance(event, MemberReported)
    assert event.report_id == report.id


def test_nobody_reports_themselves() -> None:
    member = make_member(NOW)
    with pytest.raises(AppError, match="self-report"):
        MemberReport.file(
            member,
            member,
            booking_id=None,
            reason=ReportReason.OTHER,
            details=None,
            filed_today=0,
            now=NOW,
        )


def test_daily_report_limit() -> None:
    file(REPORTS_PER_DAY - 1)
    with pytest.raises(AppError, match="report-limit"):
        file(REPORTS_PER_DAY)


@pytest.mark.parametrize(
    "path",
    [
        [ReportStatus.REVIEWED],
        [ReportStatus.ACTIONED],
        [ReportStatus.REVIEWED, ReportStatus.ACTIONED],
    ],
)
def test_review_transitions(path: list[ReportStatus]) -> None:
    report, by = file(), make_member(NOW, role=Role.COORDINATOR)
    for step, outcome in enumerate(path):
        report.review(by, outcome, NOW + step * timedelta(minutes=1))
    assert (report.status, report.reviewed_by) == (path[-1], by.id)


@pytest.mark.parametrize(
    "path",
    [
        [ReportStatus.OPEN],
        [ReportStatus.ACTIONED, ReportStatus.REVIEWED],
        [ReportStatus.REVIEWED, ReportStatus.REVIEWED],
        [ReportStatus.ACTIONED, ReportStatus.ACTIONED],
    ],
)
def test_reviews_never_go_back(path: list[ReportStatus]) -> None:
    report, by = file(), make_member(NOW, role=Role.COORDINATOR)
    *before, last = path
    for outcome in before:
        report.review(by, outcome, NOW)
    with pytest.raises(AppError, match="invalid-report-transition"):
        report.review(by, last, NOW)


@pytest.mark.parametrize("who", ["member", "other cohort", "reported", "suspended"])
def test_only_a_coordinator_of_the_cohort_reviews(who: str) -> None:
    report, by = file(), make_member(NOW, role=Role.COORDINATOR)
    match who:
        case "member":
            by.role = Role.MEMBER
        case "other cohort":
            by.is_test = True
        case "reported":
            by.id = report.reported_id
        case "suspended":
            by.status = by.status.SUSPENDED
    with pytest.raises(AppError, match="not-a-coordinator"):
        report.review(by, ReportStatus.REVIEWED, NOW)
    assert report.status is ReportStatus.OPEN


def test_open_and_actioned_reports_keep_a_purged_member_recognizable() -> None:
    assert {ReportStatus.OPEN, ReportStatus.ACTIONED} == RECOGNIZING
