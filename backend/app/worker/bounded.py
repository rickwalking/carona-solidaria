"""Runs a handler or a task so that it cannot take the worker down with it."""

import asyncio
from collections.abc import Coroutine
from typing import Any


class LeakedCancellationError(Exception):
    """The work ended as cancelled, but nobody cancelled it: a failure like any other."""


class WorkerStuckError(BaseException):
    """Cancelled work did not end, for example a rollback on a connection that went silent.
    Only a new process helps, so this is not an `Exception`: no handler of those stops it."""


async def end(*tasks: asyncio.Task[Any], cleanup_seconds: float) -> None:
    """Cancel tasks and wait until they are gone."""
    for task in tasks:
        task.cancel()
    done, pending = await asyncio.wait(tasks, timeout=cleanup_seconds)
    for task in done:
        if not task.cancelled():
            task.exception()  # Mark it as seen; the caller already knows why it ends.
    if pending:
        raise WorkerStuckError


async def run_bounded(
    work: Coroutine[Any, Any, None], seconds: float, cleanup_seconds: float
) -> None:
    """Run `work`, for `seconds` at most. Raises its error, or `TimeoutError`."""
    task = asyncio.create_task(work)
    try:
        done, _ = await asyncio.wait({task}, timeout=seconds)
    except asyncio.CancelledError:
        await end(task, cleanup_seconds=cleanup_seconds)
        raise
    if not done:
        await end(task, cleanup_seconds=cleanup_seconds)
        raise TimeoutError
    if task.cancelled():
        raise LeakedCancellationError
    task.result()
