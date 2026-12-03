"""Builds the demo's database the way the app's image sets one up, then adds the demo data

Runs in Pyodide under Node, against the same PGlite the page loads, so the database the page gets
is one this runtime made. The steps are the image's own startup commands, in its order: the two
data keys, the bootstrap job creating the roles, the migrate job, and then the demo seed

`runtime.install()` must have run first, and asyncio.run must be able to wait, as Pyodide's run_sync
does under Node
"""

import contextlib
import os
import sys

import server


def _run_command(module, *arguments: str) -> None:
    """Run one of the app's command line entries, as the image's startup does"""
    saved = sys.argv
    sys.argv = [module.__name__, *arguments]
    try:
        module.main()
    finally:
        sys.argv = saved


async def build(origin: str, pinned_day: str) -> None:
    """Set up the database and seed the demo data, ending on the pinned day

    Args:
        origin: The address the demo is built for
        pinned_day: The demo's today, as YYYY-MM-DD
    """
    server._configure(origin)
    os.environ["DEMO_PINNED_DAY"] = pinned_day

    from app.db import bank_transaction_key, encryption_key, jobs

    # The setup lock holds a transaction open while the job runs on other logins. With one
    # connection those would share it, and one build runs at a time, so it's left out
    @contextlib.asynccontextmanager
    async def _alone(engine, job):
        yield

    jobs._one_run_at_a_time = _alone

    _run_command(encryption_key, "ensure-key")
    _run_command(bank_transaction_key, "ensure-key")
    _run_command(jobs, "bootstrap")
    _run_command(jobs, "migrate")

    import seed_demo_data

    await seed_demo_data.seed_dev_data()
