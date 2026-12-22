"""The pages of the console. They only read forms, call domain services and pick a template."""

import re
import uuid
from collections.abc import Mapping
from datetime import datetime
from http import HTTPStatus
from typing import Any

from pydantic import ValidationError
from sqladmin import BaseView
from starlette.requests import Request
from starlette.responses import Response

from app.admin.routing import Context, action, page
from app.admin.session import SESSION_COOKIE, FreshAuthNotConfirmedError, redirect, signed_out
from app.core.errors import AppError
from app.core.system.audit import AuditAction, AuditTarget, Change, list_entries
from app.modules.caronas.service import RideKind
from app.modules.events.schemas import EventCreate, ManagedEvent
from app.modules.membership.models import MemberStatus, Role
from app.modules.membership.service import ReportStatus
from app.shared.clock import LOCAL_TIME
from app.shared.queues import Queue
from app.worker.dead_letters import DeadLetterNotFoundError

PAGE_SIZE = 50
# Not `:int` in the route: that would convert any number of digits, before the session check.
_MESSAGE_NUMBER = re.compile(r"[0-9]{1,18}")
MEMBER = "/admin/members/{member_id}"
EVENT = "/admin/events/{event_id}"
LISTED_STATUSES = [status for status in MemberStatus if status is not MemberStatus.PURGED]


def _text(request: Request, name: str) -> str:
    value: str = request.state.form.get(name, "")
    return value


def _is_test(request: Request) -> bool:
    return _text(request, "is_test") == "true"


class HomeView(BaseView):
    name = "home"

    @page("/")
    async def home(self, ctx: Context) -> Response:
        return redirect("/admin/members")

    @page("/not-confirmed")
    async def not_confirmed(self, ctx: Context) -> Response:
        """After a confirmation of the identity that the provider did not vouch for."""
        raise FreshAuthNotConfirmedError

    @page("/logout", method="POST")
    async def sign_out(self, ctx: Context) -> Response:
        await ctx.console.close_session(ctx.request.cookies[SESSION_COOKIE])
        return signed_out()


class MembersView(BaseView):
    name = "members"

    @page("/members")
    async def list(self, ctx: Context) -> Response:
        asked = ctx.request.query_params.get("status", MemberStatus.PENDING)
        status = MemberStatus(asked) if asked in LISTED_STATUSES else MemberStatus.PENDING
        members, cursor = await ctx.console.list_members(
            ctx.operator, status, ctx.request.query_params.get("cursor"), PAGE_SIZE
        )
        return await ctx.render(
            "members", members=members, cursor=cursor, status=status, statuses=LISTED_STATUSES
        )

    @page("/members/search", method="POST")
    async def search(self, ctx: Context) -> Response:
        text = (_text(ctx.request, "text"))[:120]
        members = await ctx.console.search_members(ctx.operator, text)
        return await ctx.render(
            "members", members=members, cursor=None, status=None, statuses=LISTED_STATUSES
        )

    @page("/members/{member_id:uuid}")
    async def show(self, ctx: Context) -> Response:
        member = await ctx.console.review(_member_id(ctx), ctx.operator)
        # Reports and no-shows are for coordinators only (CS-010). A returning member's reports
        # are the ones about the purged account that they signed in as.
        about = [member.id, *([member.recognized_as] if member.recognized_as else [])]
        reports, _ = await ctx.safety.list_reports(ctx.operator, None, None, PAGE_SIZE, about=about)
        # Nobody reads their own: it would tell who marked them.
        own = member.id == ctx.operator.id
        no_shows = (
            None if own else await ctx.moderation.no_show_count(member.id, is_test=member.is_test)
        )
        ended = (
            None
            if own
            else await ctx.moderation.ended_by_block_count(member.id, is_test=member.is_test)
        )
        return await ctx.render(
            "member",
            member=member,
            roles=list(Role),
            reports=reports,
            no_shows=no_shows,
            ended_by_block=ended,
        )

    @page("/members/{member_id:uuid}/deletion", fresh=True)
    async def confirm_deletion(self, ctx: Context) -> Response:
        member = await ctx.console.review(_member_id(ctx), ctx.operator, to_identify=True)
        return await ctx.render("member_deletion", member=member)

    @action("/members/{member_id:uuid}/approve", back=MEMBER)
    async def approve(self, ctx: Context) -> Change:
        return await ctx.membership.approve(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/reject", back=MEMBER)
    async def reject(self, ctx: Context) -> Change:
        return await ctx.membership.reject(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/reset", back=MEMBER)
    async def reset(self, ctx: Context) -> Change:
        return await ctx.membership.reset_to_pending(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/suspend", back=MEMBER, fresh=True)
    async def suspend(self, ctx: Context) -> Change:
        return await ctx.membership.suspend(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/reactivate", back=MEMBER, fresh=True)
    async def reactivate(self, ctx: Context) -> Change:
        return await ctx.membership.reactivate(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/delete", back=MEMBER, fresh=True)
    async def delete(self, ctx: Context) -> Change | Response:
        if _text(ctx.request, "verified") != "true":
            return redirect(f"/admin/members/{_member_id(ctx)}/deletion")
        return await ctx.console.request_deletion(_member_id(ctx), ctx.operator.id)

    @action("/members/{member_id:uuid}/role", back=MEMBER, fresh=True, admin_only=True)
    async def change_role(self, ctx: Context) -> Change:
        role = _text(ctx.request, "role")
        if role not in Role:
            raise InvalidFormError
        return await ctx.console.change_role(_member_id(ctx), Role(role), ctx.operator.id)

    @action("/members/{member_id:uuid}/cohort", back=MEMBER, fresh=True, admin_only=True)
    async def change_cohort(self, ctx: Context) -> Change:
        is_test = _is_test(ctx.request)
        return await ctx.console.change_cohort(_member_id(ctx), is_test, ctx.operator.id)

    # Not `fresh`: whoever contains a leaked session must not have to wait.
    @action("/members/{member_id:uuid}/revoke-sessions", back=MEMBER, admin_only=True)
    async def revoke_sessions(self, ctx: Context) -> Change:
        return await ctx.console.revoke_sessions(_member_id(ctx), ctx.operator.id)


REPORT = "/admin/reports/{report_id}"
REPORT_STATUSES = list(ReportStatus)


class ReportsView(BaseView):
    """Reports between members (CS-010). Only coordinators ever read them."""

    name = "reports"

    @page("/reports")
    async def list(self, ctx: Context) -> Response:
        asked = ctx.request.query_params.get("status", ReportStatus.OPEN)
        status = ReportStatus(asked) if asked in ReportStatus else ReportStatus.OPEN
        reports, cursor = await ctx.safety.list_reports(
            ctx.operator, status, ctx.request.query_params.get("cursor"), PAGE_SIZE
        )
        return await ctx.render(
            "reports", reports=reports, cursor=cursor, status=status, statuses=REPORT_STATUSES
        )

    @page("/reports/{report_id:uuid}")
    async def show(self, ctx: Context) -> Response:
        report = await ctx.safety.get_report(_report_id(ctx), ctx.operator)
        rides = None
        if report.booking_id:
            rides = await ctx.moderation.rides_of_booking(report.booking_id, ctx.operator.cohorts)
        return await ctx.render("report", report=report, rides=rides)

    @action("/reports/{report_id:uuid}/review", back=REPORT)
    async def review(self, ctx: Context) -> Change:
        return await ctx.safety.review_report(
            _report_id(ctx), ctx.operator.id, ReportStatus.REVIEWED
        )

    # A fresh sign-in: acting on a report is high-impact (plan, OPEN-6).
    @action("/reports/{report_id:uuid}/action", back=REPORT, fresh=True)
    async def act(self, ctx: Context) -> Change:
        return await ctx.safety.review_report(
            _report_id(ctx), ctx.operator.id, ReportStatus.ACTIONED
        )


OFFER = "/admin/offers/{offer_id}"
REQUEST = "/admin/requests/{request_id}"


class RidesView(BaseView):
    """The notes of an offer or a request, which coordinators may hide (CS-010)."""

    name = "rides"

    @page("/offers/{offer_id:uuid}")
    async def offer(self, ctx: Context) -> Response:
        notes = await ctx.moderation.notes_of(RideKind.OFFER, _ride_id(ctx), ctx.operator.cohorts)
        return await ctx.render("ride_notes", ride=notes, path=OFFER.format(offer_id=notes.id))

    @page("/requests/{request_id:uuid}")
    async def request(self, ctx: Context) -> Response:
        notes = await ctx.moderation.notes_of(RideKind.REQUEST, _ride_id(ctx), ctx.operator.cohorts)
        path = REQUEST.format(request_id=notes.id)
        return await ctx.render("ride_notes", ride=notes, path=path)

    @action("/offers/{offer_id:uuid}/notes/hide", back=OFFER)
    async def hide_offer_notes(self, ctx: Context) -> Change:
        return await self._notes(ctx, RideKind.OFFER, hidden=True)

    @action("/offers/{offer_id:uuid}/notes/show", back=OFFER)
    async def show_offer_notes(self, ctx: Context) -> Change:
        return await self._notes(ctx, RideKind.OFFER, hidden=False)

    @action("/requests/{request_id:uuid}/notes/hide", back=REQUEST)
    async def hide_request_notes(self, ctx: Context) -> Change:
        return await self._notes(ctx, RideKind.REQUEST, hidden=True)

    @action("/requests/{request_id:uuid}/notes/show", back=REQUEST)
    async def show_request_notes(self, ctx: Context) -> Change:
        return await self._notes(ctx, RideKind.REQUEST, hidden=False)

    @staticmethod
    async def _notes(ctx: Context, kind: RideKind, *, hidden: bool) -> Change:
        return await ctx.moderation.set_notes_hidden(
            kind, _ride_id(ctx), ctx.operator.id, hidden=hidden
        )


def _report_id(ctx: Context) -> uuid.UUID:
    report_id: uuid.UUID = ctx.request.path_params["report_id"]
    return report_id


def _ride_id(ctx: Context) -> uuid.UUID:
    params = ctx.request.path_params
    ride_id: uuid.UUID = params.get("offer_id") or params["request_id"]
    return ride_id


class InvalidFormError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "invalid-form"


def _member_id(ctx: Context) -> uuid.UUID:
    member_id: uuid.UUID = ctx.request.path_params["member_id"]
    return member_id


def _event_id(ctx: Context) -> uuid.UUID:
    event_id: uuid.UUID = ctx.request.path_params["event_id"]
    return event_id


def _to_event(form: Mapping[str, str]) -> EventCreate:
    """From what the browser sends: local times without a zone, CRLF line breaks, and
    decimal commas."""

    def moment(name: str) -> datetime | None:
        try:
            return datetime.fromisoformat(form[name]).replace(tzinfo=LOCAL_TIME)
        except ValueError:
            return None

    return EventCreate.model_validate(
        {
            "title": form["title"],
            "description": form["description"].replace("\r\n", "\n").strip() or None,
            "starts_at": moment("starts_at"),
            "ends_at": moment("ends_at"),
            "venue_name": form["venue_name"],
            "venue_point": {
                "lat": form["lat"].replace(",", "."),
                "lng": form["lng"].replace(",", "."),
            },
            "is_test": form["is_test"] == "true",
        }
    )


EVENT_FIELDS = (
    "title",
    "description",
    "starts_at",
    "ends_at",
    "venue_name",
    "lat",
    "lng",
    "is_test",
)


def _to_form(event: ManagedEvent) -> dict[str, str]:
    def moment(value: datetime) -> str:
        return value.astimezone(LOCAL_TIME).strftime("%Y-%m-%dT%H:%M")

    return {
        "title": event.title,
        "description": event.description or "",
        "starts_at": moment(event.starts_at),
        "ends_at": moment(event.ends_at),
        "venue_name": event.venue_name,
        "lat": str(event.venue_point.lat),
        "lng": str(event.venue_point.lng),
        "is_test": str(event.is_test).lower(),
    }


class EventsView(BaseView):
    name = "events"

    @page("/events")
    async def list(self, ctx: Context) -> Response:
        events, cursor = await ctx.events.list_managed(
            ctx.operator.cohorts, ctx.request.query_params.get("cursor"), PAGE_SIZE
        )
        return await ctx.render("events", events=events, cursor=cursor)

    @page("/events/new")
    async def new(self, ctx: Context) -> Response:
        return await self._form(ctx, dict.fromkeys(EVENT_FIELDS, ""), None)

    @page("/events/{event_id:uuid}")
    async def show(self, ctx: Context) -> Response:
        event = await ctx.events.get_managed(_event_id(ctx), ctx.operator.cohorts)
        return await self._form(ctx, _to_form(event), event)

    @action("/events/new", back="/admin/events")
    async def create(self, ctx: Context) -> Change | Response:
        form = {name: _text(ctx.request, name) for name in EVENT_FIELDS}
        try:
            event = await ctx.events.create(_to_event(form), ctx.operator.id)
        except ValidationError as exc:
            return await self._form(ctx, form, None, invalid=exc)
        except AppError as exc:
            return await self._form(ctx, form, None, refused=exc)
        return Change(AuditAction.EVENT_CREATED, AuditTarget.EVENT, event.id)

    @action("/events/{event_id:uuid}", back=EVENT)
    async def edit(self, ctx: Context) -> Change | Response:
        event = await ctx.events.get_managed(_event_id(ctx), ctx.operator.cohorts)
        form = {name: _text(ctx.request, name) for name in EVENT_FIELDS}
        # The inputs hold minutes: an unchanged time must not count as a new one.
        shown = _to_form(event)
        try:
            data = _to_event(form)
            kept = {n: getattr(event, n) for n in ("starts_at", "ends_at") if form[n] == shown[n]}
            change = await ctx.events.update(
                event.id, data.model_copy(update=kept), ctx.operator.id
            )
        except ValidationError as exc:
            return await self._form(ctx, form, event, invalid=exc)
        except AppError as exc:
            return await self._form(ctx, form, event, refused=exc)
        return change

    @action("/events/{event_id:uuid}/cancel", back=EVENT, fresh=True)
    async def cancel(self, ctx: Context) -> Change | Response:
        if _text(ctx.request, "confirmed") != "true":
            return redirect(EVENT.format(event_id=_event_id(ctx)))
        return await ctx.events.cancel(_event_id(ctx), ctx.operator.id)

    @action("/events/{event_id:uuid}/cohort", back=EVENT, fresh=True, admin_only=True)
    async def change_cohort(self, ctx: Context) -> Change:
        is_test = _is_test(ctx.request)
        return await ctx.events.change_cohort(_event_id(ctx), is_test, ctx.operator.id)

    @staticmethod
    async def _form(
        ctx: Context,
        form: Mapping[str, str],
        event: ManagedEvent | None,
        *,
        invalid: ValidationError | None = None,
        refused: AppError | None = None,
    ) -> Response:
        status: int = HTTPStatus.OK
        errors: set[Any] = set()
        if invalid is not None:
            status = HTTPStatus.UNPROCESSABLE_CONTENT
            errors = {error["loc"][-1] for error in invalid.errors()}
        if refused is not None:
            status = refused.status
        return await ctx.render(
            "event",
            status,
            form=form,
            event=event,
            can_cancel=event is not None
            and event.is_active
            and event.ends_at > ctx.request.app.state.auth.clock.now(),
            errors=errors,
            refused=refused.code if refused else None,
        )


class DeadLettersView(BaseView):
    name = "dead-letters"

    @page("/dead-letters")
    async def list(self, ctx: Context) -> Response:
        _check_real(ctx)
        return await ctx.render("dead_letters", letters=await ctx.dead_letters.list_all())

    @action("/dead-letters/{queue}/{number}/replay", back="/admin/dead-letters", fresh=True)
    async def replay(self, ctx: Context) -> Change:
        _check_real(ctx)
        return await ctx.dead_letters.replay(*_letter(ctx))

    @action("/dead-letters/{queue}/{number}/discard", back="/admin/dead-letters", fresh=True)
    async def discard(self, ctx: Context) -> Change:
        _check_real(ctx)
        return await ctx.dead_letters.discard(*_letter(ctx))


def _check_real(ctx: Context) -> None:
    """The queues are shared by both cohorts, and a test account never touches real data."""
    if ctx.operator.is_test:
        raise DeadLetterNotFoundError


def _letter(ctx: Context) -> tuple[Queue, int]:
    queue, number = ctx.request.path_params["queue"], ctx.request.path_params["number"]
    if queue not in Queue or not _MESSAGE_NUMBER.fullmatch(number):
        raise DeadLetterNotFoundError
    return Queue(queue), int(number)


class AuditView(BaseView):
    name = "audit"

    @page("/audit", admin_only=True)
    async def list(self, ctx: Context) -> Response:
        cursor = ctx.request.query_params.get("cursor")
        entries, cursor = await list_entries(ctx.session, cursor, PAGE_SIZE)
        return await ctx.render("audit", entries=entries, cursor=cursor)


VIEWS = (HomeView, MembersView, ReportsView, RidesView, EventsView, DeadLettersView, AuditView)
