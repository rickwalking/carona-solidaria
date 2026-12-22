"""Reports, hidden notes, no-shows and returning members in the admin console (CS-010)."""

from datetime import timedelta
from typing import Any

import pytest

from app.core.system import audit
from app.modules.caronas.models import Direction, RideOffer, RideRequest
from app.modules.membership.models import (
    Member,
    MemberReport,
    MemberStatus,
    ReportReason,
    ReportStatus,
    Role,
)
from app.shared.geo import GeoPoint
from app.shared.ids import new_id
from tests.helpers.admin import STALE, Console, text_of
from tests.helpers.events import make_event

HOUR = timedelta(hours=1)
PLACE = GeoPoint(lat=-10.51, lng=-50.26)
DETAILS = "Mandou mensagens a noite toda"


async def report_about(
    console: Console, reported: Member, *, is_test: bool = False, **values: Any
) -> MemberReport:
    reporter = await console.member(is_test=is_test, name="Rita Relata")
    report = MemberReport.file(
        reporter,
        reported,
        booking_id=None,
        reason=ReportReason.HARASSMENT,
        details=DETAILS,
        filed_today=0,
        now=console.clock.now(),
    )
    for name, value in values.items():
        setattr(report, name, value)
    await console.server.add(report)
    return report


async def report_status(console: Console, report: MemberReport) -> ReportStatus:
    async with console.server.sessions() as session:
        return (await session.get_one(MemberReport, report.id)).status


async def test_coordinators_list_read_and_review_reports(console: Console) -> None:
    coordinator, token = await console.operator()
    reported = await console.member(name="Dito Denunciado")
    report = await report_about(console, reported)

    listed = text_of(await console.get("/reports", token))
    for words in ("Dito Denunciado", "Rita Relata", "Assédio"):
        assert words in listed
    shown = text_of(await console.get(f"/reports/{report.id}", token))
    assert DETAILS in shown

    response = await console.post(f"/reports/{report.id}/review", token)
    assert response.status_code == 303, text_of(response)
    assert response.headers["location"] == f"/admin/reports/{report.id}?done=report_reviewed"
    assert await report_status(console, report) is ReportStatus.REVIEWED
    payload = {"before": {"status": "open"}, "after": {"status": "reviewed"}}
    assert await console.audited() == [("report_reviewed", coordinator.id, report.id, payload)]
    assert "Nenhuma denúncia" in text_of(await console.get("/reports", token)), "only open ones"
    assert "Dito" in text_of(await console.get("/reports?status=reviewed", token))

    again = await console.post(f"/reports/{report.id}/review", token)
    assert again.status_code == 409
    assert len(await console.audit()) == 1


async def test_acting_on_a_report_needs_a_fresh_sign_in(console: Console) -> None:
    coordinator = await console.member(Role.COORDINATOR)
    report = await report_about(console, await console.member())
    stale = await console.session(coordinator, STALE)
    refused = await console.post(f"/reports/{report.id}/action", stale)
    assert refused.status_code == 403
    assert await report_status(console, report) is ReportStatus.OPEN
    fresh = await console.session(coordinator)
    assert (await console.post(f"/reports/{report.id}/action", fresh)).status_code == 303
    assert await report_status(console, report) is ReportStatus.ACTIONED
    ((action, *_),) = await console.audited()
    assert action == "report_actioned"


async def test_reports_stay_in_their_cohort_and_away_from_the_reported(console: Console) -> None:
    _, token = await console.operator()
    tested = await report_about(console, await console.member(is_test=True), is_test=True)
    assert (await console.get(f"/reports/{tested.id}", token)).status_code == 404
    assert (await console.post(f"/reports/{tested.id}/review", token)).status_code == 404
    assert "Nenhuma denúncia" in text_of(await console.get("/reports", token))

    reported, own_token = await console.operator()
    about_me = await report_about(console, reported)
    answer = await console.post(f"/reports/{about_me.id}/review", own_token)
    assert answer.status_code == 403, "nobody reviews a report about themselves"
    assert await console.audited() == []
    # Nor reads it, or learns who wrote it: neither in the list nor on their own page.
    assert (await console.get(f"/reports/{about_me.id}", own_token)).status_code == 404
    listed = text_of(await console.get("/reports", own_token))
    own_page = text_of(await console.get(f"/members/{reported.id}", own_token))
    for page in (listed, own_page):
        assert "Rita" not in page
        assert "Faltas marcadas" not in own_page
    _, other_token = await console.operator()
    assert "Rita" in text_of(await console.get("/reports", other_token))


async def test_the_member_page_shows_reports_no_shows_and_a_returning_member(
    console: Console,
) -> None:
    _, token = await console.operator()
    tombstone = await console.member(
        status=MemberStatus.PURGED,
        purged_at=console.clock.now(),
        name=None,
        phone=None,
        birth_date=None,
        consents=[],
    )
    await report_about(console, tombstone)
    returning = await console.member(status=MemberStatus.PENDING, recognized_as=tombstone.id)
    page = text_of(await console.get(f"/members/{returning.id}", token))
    assert "Conta nova de alguém denunciado" in page
    assert "Assédio" in page
    assert "Faltas marcadas nos últimos 90 dias: 0" in page
    assert "encerrou com um bloqueio, nos últimos 90 dias: 0" in page
    plain = await console.member()
    page = text_of(await console.get(f"/members/{plain.id}", token))
    assert "Conta nova" not in page
    assert "Nenhuma denúncia" in page


async def rides(console: Console) -> tuple[RideOffer, RideRequest]:
    now = console.clock.now()
    driver, passenger = await console.member(), await console.member()
    event = make_event(now, driver.id)
    offer = RideOffer(
        id=new_id(),
        event_id=event.id,
        driver_id=driver.id,
        is_test=False,
        direction=Direction.ROUND_TRIP,
        seats_total=3,
        departure_at=event.starts_at - HOUR,
        vehicle_description="Gol prata",
        notes="Chamem no zap 11999990000",
        bookings=[],
    )
    offer.place_origin(PLACE)
    offer.publish_offer(now)
    request = RideRequest(
        id=new_id(),
        event_id=event.id,
        passenger_id=passenger.id,
        is_test=False,
        direction=Direction.ROUND_TRIP,
        seats_needed=1,
        accompanying_minors=0,
        notes="Chamem no zap 11999990000",
    )
    request.publish_request(PLACE, now)
    await console.server.add(event, offer, request)
    return offer, request


async def hidden_at(console: Console, ride: RideOffer | RideRequest) -> object:
    async with console.server.sessions() as session:
        found: RideOffer | RideRequest = await session.get_one(type(ride), ride.id)
        return found.notes_hidden_at


@pytest.mark.parametrize("kind", ["offers", "requests"])
async def test_coordinators_hide_and_show_notes(console: Console, kind: str) -> None:
    coordinator, token = await console.operator()
    offer, request = await rides(console)
    ride = offer if kind == "offers" else request
    path = f"/{kind}/{ride.id}"
    assert "Chamem no zap" in text_of(await console.get(path, token))

    hidden = await console.post(f"{path}/notes/hide", token)
    assert hidden.status_code == 303, text_of(hidden)
    assert hidden.headers["location"] == f"/admin{path}?done=notes_hidden"
    assert await hidden_at(console, ride) == console.clock.now()
    assert (await console.post(f"{path}/notes/hide", token)).status_code == 409
    assert (await console.post(f"{path}/notes/show", token)).status_code == 303
    assert await hidden_at(console, ride) is None
    target = "offer" if kind == "offers" else "request"
    assert [(a, actor, t) for a, actor, t, _ in await console.audited()] == [
        ("notes_hidden", coordinator.id, ride.id),
        ("notes_shown", coordinator.id, ride.id),
    ]
    assert target in {e.target_type for e in await console.audit()}


async def test_rides_of_the_other_cohort_are_not_found(console: Console) -> None:
    _, token = await console.operator(is_test=True)
    offer, request = await rides(console)
    for path in (f"/offers/{offer.id}", f"/requests/{request.id}"):
        assert (await console.get(path, token)).status_code == 404
        assert (await console.post(f"{path}/notes/hide", token)).status_code == 403
    assert await hidden_at(console, offer) is None
    assert await console.audited() == []


async def test_a_change_that_cannot_be_audited_does_not_happen(
    console: Console, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The change and its audit entry are kept together, or neither is."""
    _, token = await console.operator()
    offer, _ = await rides(console)
    report = await report_about(console, await console.member())

    def fail(_change: object) -> dict[str, Any]:
        raise audit.UnsafeAuditValueError("planted")

    monkeypatch.setattr(audit, "to_payload", fail)
    with pytest.raises(audit.UnsafeAuditValueError):
        await console.post(f"/offers/{offer.id}/notes/hide", token)
    with pytest.raises(audit.UnsafeAuditValueError):
        await console.post(f"/reports/{report.id}/review", token)
    assert await hidden_at(console, offer) is None
    assert await report_status(console, report) is ReportStatus.OPEN
    assert await console.audited() == []
