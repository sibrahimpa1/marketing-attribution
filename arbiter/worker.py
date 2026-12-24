"""The job worker: one process that queues the nightly work and runs whatever is due.
SIGTERM finishes the current job and exits; a killed worker's job is picked up when its lease ends."""
import logging
import signal
import sys
import threading

from .platform import logs

log = logging.getLogger("worker")


def run(svc, stop=None, idle=5.0):
    stop = stop or threading.Event()
    while not stop.is_set():
        try:
            svc.nightly()                       # keyed by day, so repeating it queues nothing new
            ran = svc.run_jobs(limit=1)
        except Exception:  # noqa: BLE001 - a locked or full database must not end the worker
            log.exception("worker pass failed")
            ran = []
        if not ran:
            stop.wait(idle)


def main():
    from .api import open_service
    logs.setup(stream=sys.stdout)
    stop = threading.Event()
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, lambda *_: stop.set())
    run(open_service(), stop)
    log.info("worker stopped")
    return 0
