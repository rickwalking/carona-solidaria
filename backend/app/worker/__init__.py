"""The worker process, `python -m app.worker`: queue consumer and periodic tasks (ADR 0008).

process.py        lifecycle: readiness, single-instance lock, heartbeat, shutdown
consumer.py       reads one message, runs its handlers, deletes it or backs off
bounded.py        time limit and clean end for handlers and tasks
periodic.py       runs tasks on an interval, between messages
maintenance.py    dead-letter sweeper and queue alerts
registry.py       which handlers and tasks exist
subscriptions.py  where the contexts' handlers and tasks are registered
repository.py     every query
"""
