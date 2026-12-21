"""Names of the pgmq queues (plan section 4b, DDD-6). Alembic creates them."""

from enum import StrEnum


class Queue(StrEnum):
    DOMAIN_EVENTS = "domain_events"
    DOMAIN_EVENTS_DLQ = "domain_events_dlq"
    JOBS = "jobs"
    JOBS_DLQ = "jobs_dlq"
