"""A request whose statement runs past the statement timeout is answered with a reason"""

import logging
import time
import uuid

import pytest
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError

from app import database
from app.statement_timeout import STATEMENT_TIMEOUT_DETAIL
from tests.conftest import TestSession, scoped_engine
from tests.routes.support.auth_helpers import _create_user, _get_auth_header

# Short enough to keep the test quick, and long enough that the sign-in checks before the read finish first
_CAP_SECONDS = 1

# Short enough to keep the test quick, and long enough that the sign-in checks before the read finish first
_LOCK_WAIT_LIMIT = "1s"

# Far under the role's 60 seconds, and far over the cap with the sign-in checks and a slow host
_CAP_NOT_THE_ROLES_LIMIT_SECONDS = 20

# What PostgreSQL reports when a statement gives up waiting for a lock, a database error other than a timeout
_LOCK_NOT_AVAILABLE_SQLSTATE = "55P03"


def _limit_request_lock_waits(connection) -> None:
    """Make each request transaction give up waiting for a lock, failing it with another database error"""
    connection.exec_driver_sql(f"SET LOCAL lock_timeout = '{_LOCK_WAIT_LIMIT}'")


async def _count_statements_waiting_for_a_lock() -> int:
    """Count the statements of this test database waiting for a lock"""
    async with TestSession() as session:
        return await session.scalar(
            text(
                "SELECT count(*) FROM pg_locks WHERE NOT granted "
                "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
            )
        )


@pytest.mark.parametrize("route_after_id", [pytest.param("", id="accounts-router"), pytest.param("/permissions", id="permissions-router")])
async def test_a_request_statement_past_the_cap_is_stopped_by_the_database_and_answers_503(client, caplog, monkeypatch, route_after_id):
    """The cap cancels the statement while the lock is still held, so nothing keeps running, and the next request succeeds

    Run for a route the accounts router holds and for one its permissions router holds. The log line names each by its full template
    """
    headers = _get_auth_header(await _create_user(client))

    # An id in the path, so the log can be seen to name the route without it
    account_id = uuid.uuid4()

    # A transaction holding the accounts table makes the request's read wait past the cap, and the cap starts only for this request
    async with TestSession() as holder:
        await holder.execute(text("LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE"))
        monkeypatch.setattr(database, "REQUEST_STATEMENT_TIMEOUT_SECONDS", _CAP_SECONDS)
        started = time.monotonic()
        with caplog.at_level(logging.WARNING):
            capped = await client.get(f"/accounts/{account_id}{route_after_id}", headers=headers)
        waited = time.monotonic() - started

        assert await _count_statements_waiting_for_a_lock() == 0, "the cancelled statement is gone while the lock is still held"
        await holder.rollback()

    assert capped.status_code == 503
    assert capped.json() == {"detail": STATEMENT_TIMEOUT_DETAIL}

    # The test role carries the 60-second limit too, so only the time shows which limit stopped it
    assert waited < _CAP_NOT_THE_ROLES_LIMIT_SECONDS, "the cap stopped the statement, not the role's limit"
    assert f"GET /accounts/{{account_id}}{route_after_id} ran past the statement timeout" in caplog.text
    assert str(account_id) not in caplog.text, "no value from the path reaches the log"
    assert "FROM accounts" in caplog.text, "the log names the statement that ran too long"

    answered = await client.get("/accounts", headers=headers)
    assert answered.status_code == 200


async def test_the_session_the_app_opens_for_a_request_carries_the_cap_and_the_one_for_other_work_does_not(monkeypatch):
    """Requests open their sessions capped through the real get_db, and background work opens its sessions without a cap"""
    monkeypatch.setattr(database, "REQUEST_STATEMENT_TIMEOUT_SECONDS", _CAP_SECONDS)

    requests = database.get_db()
    request_session = await anext(requests)
    try:
        assert request_session.sync_session.info == database.request_session_options()["info"]
    finally:
        await requests.aclose()

    other_work = database.get_session_factory()()
    try:
        assert other_work.sync_session.info == {}, "work with no request attached keeps the role's limit"
    finally:
        await other_work.close()


async def test_a_request_session_adds_nothing_when_the_cap_is_the_roles_limit(monkeypatch):
    """An install that leaves the setting alone runs its requests as before, with no statement added to their transactions"""
    monkeypatch.setattr(database, "REQUEST_STATEMENT_TIMEOUT_SECONDS", database.APP_STATEMENT_TIMEOUT_SECONDS)

    assert database.request_session_options() == {}


async def test_any_other_database_error_stays_a_server_fault(client, caplog):
    """Only a statement the timeout cancelled reads as the server taking too long"""
    headers = _get_auth_header(await _create_user(client))

    async with TestSession() as holder:
        await holder.execute(text("LOCK TABLE accounts IN ACCESS EXCLUSIVE MODE"))
        event.listen(scoped_engine.sync_engine, "begin", _limit_request_lock_waits)
        try:
            with caplog.at_level(logging.WARNING), pytest.raises(DBAPIError) as raised:
                await client.get("/accounts", headers=headers)
        finally:
            event.remove(scoped_engine.sync_engine, "begin", _limit_request_lock_waits)
        await holder.rollback()

    assert raised.value.orig.sqlstate == _LOCK_NOT_AVAILABLE_SQLSTATE
    assert "ran past the statement timeout" not in caplog.text
