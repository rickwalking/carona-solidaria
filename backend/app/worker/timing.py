"""Every duration of the worker, in seconds. Tests pass short ones."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Timing:
    # Pause when both queues are empty.
    poll: float = 1
    # A read message is hidden from other reads for this long...
    visibility: int = 60
    # ...and a running handler renews it this often.
    visibility_heartbeat: float = 30
    handler_timeout: float = 300
    # Wait after the 1st, 2nd, 3rd failure, and after every later one.
    backoff: tuple[int, ...] = (30, 120, 600, 1800)
    # The row that /ready checks.
    worker_heartbeat: float = 30
    maintenance: float = 300
    # Between attempts to reach the database.
    retry: float = 2
    # How long a stop waits for the running handler, and then how long cancelled work may take
    # to roll back. Together under the 10 s after which Docker kills.
    shutdown_grace: float = 5
    cleanup: float = 3
    # After losing the database, how long to wait for Postgres to release our old lock.
    lock_retry: float = 60

    def backoff_after(self, reads: int) -> int:
        return self.backoff[min(reads, len(self.backoff)) - 1]
