"""Messages that membership publishes. `service` re-exports them for other contexts."""

import uuid

from app.shared.events import DomainEvent, Job


class MemberOnboarded(DomainEvent):
    """Somebody finished the registration and waits for a coordinator."""

    member_id: uuid.UUID


class MemberApproved(DomainEvent):
    member_id: uuid.UUID


class MemberRejected(DomainEvent):
    member_id: uuid.UUID


class RoleGranted(DomainEvent):
    """An admin gave a member more power. Taking it away is no event."""

    member_id: uuid.UUID
    granted_by: uuid.UUID


class DeletionStepFailed(DomainEvent):
    """A deletion step has used up its tries. Its job is in the dead letters."""

    member_id: uuid.UUID


class MemberSuspended(DomainEvent):
    """A coordinator, or the member's own withdrawal of consent, closed the account."""

    member_id: uuid.UUID


class MemberBlockedMember(DomainEvent):
    """Caronas ends the bookings between the two. The blocked member is never told who."""

    blocker_id: uuid.UUID
    blocked_id: uuid.UUID


class MemberReported(DomainEvent):
    """Coordinators are told, and review the report in the admin console."""

    report_id: uuid.UUID


class ReturningMemberRecognized(DomainEvent):
    """A new account signed in with a provider account of a purged member whose reports keep
    it recognizable (ADR 0009). Coordinators are told before they approve it."""

    member_id: uuid.UUID
    tombstone_id: uuid.UUID


class CheckReturningMember(Job):
    """A first sign-in: compare the new account with the purged members that reports keep
    recognizable. The worker does it, because only it holds the pepper of the hashes."""

    member_id: uuid.UUID


class ContinueDeletion(Job):
    """Run the due deletion steps of a member, and try the ones that had given up again."""

    member_id: uuid.UUID
