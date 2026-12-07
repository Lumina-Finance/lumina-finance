"""Starts the app's server in the page and answers the page's requests, one at a time

The app is the shipped one, unchanged. It is built on through the points `app.extension` supports:
saves of imports and the bank sync worker's jobs run here, after each answer, and every email the
app sends is shown to the visitor in place of being sent. Everything runs one request at a time,
since the database has a single connection that two transactions can't share

`runtime.install()` must have run first
"""

import asyncio
import contextvars
import os
import sys
from pathlib import Path

import runtime

# Where the build unpacks the server's own files
SERVER_ROOT = "/srv"

# The demo user the page signs in as
DEMO_EMAIL = "demo@example.com"
DEMO_PASSWORD = "password"  # noqa: S105

# How many bank sync jobs run after one answer, enough for a visitor's own connections
_JOBS_PER_ANSWER = 5

_client = None
_turn = asyncio.Lock()

# The saves of imports asked for, run after the answer that asked for them
_saves: list[tuple] = []

# Called with each email the app sends: recipient, subject and text
_show_email = None


def _configure(origin: str) -> None:
    """Set what the app reads from its environment, before it is imported"""
    os.environ.update(
        # Every login reaches the one PGlite connection, so the address and passwords are placeholders
        DB_HOST=runtime.DATABASE_HOST,
        DB_PORT="5432",
        DB_NAME="postgres",
        DB_USER="postgres",
        DB_PASSWORD="demo",
        APP_DB_PASSWORD="demo",
        MIGRATOR_DB_PASSWORD="demo",
        APP_URL=origin,
        JWT_ACCESS_PRIVATE_KEY_PATH=f"{SERVER_ROOT}/keys/access_private.pem",
        JWT_REFRESH_PRIVATE_KEY_PATH=f"{SERVER_ROOT}/keys/refresh_private.pem",
        EMAIL_BACKEND="logging",
        LOG_LEVEL="WARNING",
        # Signing in at the bank leaves the page and would end the demo
        BANK_SYNC_ENABLE_BANKING_ENABLED="false",
        # The one PGlite connection can't serve two syncs at once
        BANK_SYNC_WORKER_CONCURRENCY="1",
        # The release the build was made from, shown in the navigation
        APP_VERSION=Path(f"{SERVER_ROOT}/app_version.txt").read_text(encoding="utf-8").strip(),
    )
    if SERVER_ROOT not in sys.path:
        sys.path.insert(0, SERVER_ROOT)


class _ShownEmail:
    """Shows each email to the visitor, since the demo has nowhere to send it"""

    async def send(self, recipient, message) -> None:
        if _show_email is not None:
            _show_email(recipient, message.subject, message.text_body)


async def _start_save(run_id, owner_id) -> None:
    """Run an import's save after the answer that asked for it"""
    _saves.append((run_id, owner_id))


async def start(origin: str, show_email=None) -> None:
    """Import the app, take the steps its own startup takes, and get ready to answer

    Args:
        origin: The page's address, which the app treats as its own
        show_email: Called with each email's recipient, subject and text
    """
    global _client, _show_email
    _show_email = show_email
    _configure(origin)

    import httpx

    import bank
    import fx
    from app import extension

    extension.set_email_sender(_ShownEmail())
    extension.set_import_save_starter(_start_save)
    extension.set_cleanup_timer_enabled(False)
    bank.install()
    fx.install(f"{SERVER_ROOT}/rates.json")

    # The checks the app's own startup runs. The app role's check proves the requests' queries run
    # under row-level security, and the database keys' that the data matches the keys shipped with it
    await extension.verify_app_role_is_unprivileged()
    await extension.verify_database_keys()
    extension.run_startup_checks()
    await extension.sync_sign_in_providers()

    # https, whatever the page is served over, so the app sets its cookies as a deployed one does
    host = origin.split("://", 1)[-1]
    # A fault in the app answers 500 as the server's own error handling sends it, never raised into the page
    transport = httpx.ASGITransport(app=extension.app, raise_app_exceptions=False)
    _client = httpx.AsyncClient(transport=transport, base_url=f"https://{host}")


async def _run_background_work() -> None:
    """Run the imports' saves and the bank sync jobs the last answer left, as the app's own runners would"""
    from app import extension

    while _saves:
        run_id, owner_id = _saves.pop(0)
        await extension.run_import_save(run_id, owner_id)
    loop = asyncio.get_event_loop()
    if loop.time() >= _next_scan["at"]:
        _next_scan["at"] = loop.time() + _SCAN_EVERY_SECONDS
        await extension.enqueue_due_work()
    await extension.run_jobs(_JOBS_PER_ANSWER)


# How often the worker's scan for connections due a scheduled sync runs, as the worker's own does
_SCAN_EVERY_SECONDS = 60
_next_scan = {"at": 0.0}


async def handle(method: str, path: str, headers: dict, body: bytes | None) -> tuple[int, list, bytes]:
    """Answer one request from the page, as the server would, then run what it left to do

    Args:
        method: The request's method
        path: The path under the API, with its query
        headers: The request's headers
        body: The request's body, if any

    Returns:
        The status, the headers as name and value pairs, and the body
    """
    async with _turn:
        response = await _client.request(method, path, headers=headers, content=body)
    # After the answer is back with the page, and before the next request's turn. In a context of its
    # own, as the app's runners have: the app runs a request in the caller's task here, so the
    # caller's context holds the request's signed-in user, and work run as them sees only their rows.
    # One turn waiting is enough, since it runs whatever every answer before it left
    if not _background_waiting["now"]:
        _background_waiting["now"] = True
        task = asyncio.get_event_loop().create_task(_take_background_turn(), context=contextvars.Context())
        _background.add(task)
    return response.status_code, list(response.headers.multi_items()), response.content


async def answer(method: str, path: str, headers_json: str, body):
    """Answer one request handed over from JavaScript, as handle() does

    Args:
        method: The request's method
        path: The path under the API, with its query
        headers_json: The request's headers, as a JSON object
        body: The request's body as a Uint8Array, or None

    Returns:
        A JavaScript array of the status, the headers as a JSON list of name and value pairs, and the
        body as a Uint8Array
    """
    import json

    from pyodide.ffi import to_js

    status, headers, content = await handle(method, path, json.loads(headers_json), None if body is None else body.to_bytes())
    return to_js([status, json.dumps(headers), content])


# Held so a task isn't collected while it runs
_background: set = set()

# Whether a background turn is queued and not yet started
_background_waiting = {"now": False}


async def _take_background_turn() -> None:
    """Run the background work in its own turn, logging a failure as the app's runners do"""
    try:
        async with _turn:
            _background_waiting["now"] = False
            await _run_background_work()
    except Exception:
        import logging

        logging.getLogger(__name__).exception("The demo's background work failed")
    finally:
        _background.discard(asyncio.current_task())
