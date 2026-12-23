"""What a read-only user may and may not change

A user the installed read-only check marks may read everything and still reach their own security
and privacy: sign-out, password, sign-in methods, data export and deleting the profile. Every other
request that writes is refused with one sentence and saves nothing, a route added later included.
The answer is asked again on each request, so lifting it applies from the next request
"""

import re
import uuid
from typing import Annotated

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_authenticated_user
from app.main import app
from app.read_only_hook import set_read_only_check
from app.services.read_only.changes import ALLOWED_CHANGES, READ_ONLY_DETAIL
from tests.routes.support import (
    ACCOUNT_PAYLOAD,
    SIGNUP_PAYLOAD,
    _create_account,
    _create_second_user,
    _create_user,
    _get_auth_header,
)
from tests.routes.support.read_only_helpers import install_read_only_check
from tests.routes.support.route_helpers import served_routes
from tests.routes.support.transaction_helpers import _create_transaction, _get_system_category_id

_READING_METHODS = {"GET", "HEAD", "OPTIONS"}

# Where every sign-in, session and profile security route lives, all of which a read-only user keeps
_SECURITY_PREFIX = "/auth/"

# The placeholder for a route's year, since an unknown id fills every other path parameter
_YEAR = "2026"

# More than this many writing routes means the walk found the real table, not a wrapper standing in for one
_MIN_REFUSED_ROUTES = 50

_NEW_PASSWORD = "NewSecurePass123!"

# The writing routes outside the security ones that a read-only user still reaches, spelled out so that
# dropping one from the app's list fails here rather than refusing a lookup or a reminder's close
_EXPECTED_ALLOWED = {
    ("POST", "/transactions/export"),
    ("POST", "/merchants/name-matches"),
    ("POST", "/tags/name-matches"),
    ("POST", "/import-rules/matches"),
    ("POST", "/transactions/import/held-bank-transactions"),
    ("POST", "/accounts/{account_id}/bank-link/history-reminder/dismiss"),
    ("POST", "/accounts/{account_id}/bank-link/cut-off-day/dismiss"),
    ("PATCH", "/me"),
}


async def _sign_up(client) -> tuple[dict, uuid.UUID]:
    """Sign up the default user and return their headers and id"""
    signup = await _create_user(client)
    return _get_auth_header(signup), uuid.UUID(signup.json()["user"]["id"])


def _writing_routes() -> set[tuple[str, str]]:
    """Return the method and path template of every route the app serves that writes, leaving out routes a test module added"""
    return {
        (method, path)
        for path, route in served_routes()
        if not route.endpoint.__module__.startswith("tests.")
        for method in route.methods
        if method not in _READING_METHODS
    }


def _fill_path(template: str) -> str:
    """Return the template with each path parameter filled with a placeholder"""
    return re.sub(r"\{(\w+)\}", lambda match: _YEAR if match.group(1) == "year" else str(uuid.uuid4()), template)


async def test_every_writing_route_outside_the_allowed_ones_is_refused_for_a_read_only_user(client):
    """A writing route is refused before its own checks, unless it is a security route or listed as allowed, and each listed route exists"""
    headers, user_id = await _sign_up(client)
    install_read_only_check(user_id)
    writing = _writing_routes()
    refused = sorted(route for route in writing if not route[1].startswith(_SECURITY_PREFIX) and route not in _EXPECTED_ALLOWED)

    assert ALLOWED_CHANGES == _EXPECTED_ALLOWED, "The allowed routes changed, so this list and the docs change with them"
    assert sorted(_EXPECTED_ALLOWED - writing) == [], "These allowed routes are missing"
    assert len(refused) > _MIN_REFUSED_ROUTES, "The walk found too few writing routes to be the whole table"
    for method, template in refused:
        response = await client.request(method, _fill_path(template), json={}, headers=headers)
        assert (response.status_code, response.json().get("detail")) == (403, READ_ONLY_DETAIL), f"{method} {template} was not refused"

    # Every other writing route, nested ones such as deleting the profile included, reaches its own checks. These
    # requests answer whatever their own checks say, so they go around the cache marker guard. That guard expects a write
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as plain_client:
        for method, template in sorted(writing - set(refused)):
            response = await plain_client.request(method, _fill_path(template), json={}, headers=headers)
            is_json = response.headers.get("content-type", "").startswith("application/json")
            assert not (is_json and response.json().get("detail") == READ_ONLY_DETAIL), f"{method} {template} was refused"


async def test_refused_changes_save_nothing(client):
    """Adding a transaction, renaming an account and changing a data setting are refused and leave the data as it was"""
    headers, user_id = await _sign_up(client)
    account = (await _create_account(client, headers)).json()
    category_id = await _get_system_category_id(client, headers)
    install_read_only_check(user_id)

    added = await _create_transaction(client, headers, account["id"], category_id)
    renamed = await client.patch(f"/accounts/{account['id']}", json={"name": "Renamed"}, headers=headers)
    currency = await client.patch("/me", json={"base_currency": "USD"}, headers=headers)
    timezone = await client.patch("/me", json={"tz": "Europe/Paris"}, headers=headers)
    mode = await client.patch("/me", json={"import_rules_mode": "manual"}, headers=headers)
    direction = await client.patch("/me", json={"import_rules_either_direction": False}, headers=headers)
    sync_time = await client.patch("/me", json={"bank_sync_time": "07:30"}, headers=headers)

    for response in (added, renamed, currency, timezone, mode, direction, sync_time):
        assert (response.status_code, response.json()["detail"]) == (403, READ_ONLY_DETAIL)
    assert (await client.get("/transactions", headers=headers)).json() == [], "no transaction was added"
    assert (await client.get(f"/accounts/{account['id']}", headers=headers)).json()["name"] == ACCOUNT_PAYLOAD["name"], "the name stayed"
    profile = (await client.get("/me", headers=headers)).json()
    assert (profile["base_currency"], profile["tz"], profile["import_rules_mode"], profile["bank_sync_time"]) == (
        "CAD",
        SIGNUP_PAYLOAD["tz"],
        "automatic",
        "18:00:00",
    ), "the main currency, timezone, import rules mode and daily sync time stayed"
    assert profile["import_rules_either_direction"] is True, "the rules still set categories in either direction"


async def test_read_only_user_keeps_their_name_and_date_format(client):
    """A profile change of name or date format goes through, and so does one sending the data settings the user already has"""
    headers, user_id = await _sign_up(client)
    install_read_only_check(user_id)

    response = await client.patch(
        "/me",
        json={
            "first_name": "Robin",
            "date_format": "iso",
            "base_currency": "CAD",
            "tz": SIGNUP_PAYLOAD["tz"],
            "import_rules_mode": "automatic",
            "import_rules_either_direction": True,
            "bank_sync_time": "18:00",
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert (response.json()["first_name"], response.json()["date_format"]) == ("Robin", "iso")


async def test_read_only_user_reads_exports_and_reaches_their_security(client):
    """Reading, both exports, starting a second factor's setup, a password change and deleting the profile all go through"""
    headers, user_id = await _sign_up(client)
    account = (await _create_account(client, headers)).json()
    transaction = (await _create_transaction(client, headers, account["id"], await _get_system_category_id(client, headers))).json()
    install_read_only_check(user_id)

    assert (await client.get("/accounts", headers=headers)).status_code == 200, "reading"
    assert (await client.get("/me/export", headers=headers)).status_code == 200, "the full export"
    exported = await client.post("/transactions/export", json={"transaction_ids": [transaction["id"]]}, headers=headers)
    assert exported.status_code == 200, "the transactions export"
    setup = await client.post("/auth/2fa/setup", json={"step_up": {"password": SIGNUP_PAYLOAD["password"]}}, headers=headers)
    assert setup.status_code == 200, "a sign-in method"
    password = await client.patch(
        "/auth/password", json={"current_password": SIGNUP_PAYLOAD["password"], "new_password": _NEW_PASSWORD}, headers=headers
    )
    assert password.status_code == 204, "the password"
    deleted = await client.post("/auth/profile/delete", json={"password": _NEW_PASSWORD}, headers=headers)
    assert deleted.status_code == 200, f"deleting the profile: {deleted.text}"


async def test_read_only_user_signs_out(client):
    """Signing out goes through for a read-only user"""
    headers, user_id = await _sign_up(client)
    install_read_only_check(user_id)

    assert (await client.post("/auth/logout", headers=headers)).status_code == 200


async def test_lifting_read_only_applies_from_the_next_request(client):
    """A refused add goes through on the next request once the check lifts read only, in the same session"""
    headers, user_id = await _sign_up(client)
    check = install_read_only_check(user_id)

    refused = await _create_account(client, headers)
    check.answer = None
    added = await _create_account(client, headers)

    assert refused.status_code == 403
    assert added.status_code == 201


async def test_a_user_the_check_does_not_mark_changes_data_as_before(client):
    """Another user on the same server adds an account while the first is read only"""
    _, user_id = await _sign_up(client)
    install_read_only_check(user_id)
    other_headers = _get_auth_header(await _create_second_user(client))

    assert (await _create_account(client, other_headers)).status_code == 201


async def test_reading_never_asks_the_check(client):
    """A read is answered without asking the check, so a check that fails never stops reading"""
    headers, user_id = await _sign_up(client)
    check = install_read_only_check(user_id)

    assert (await client.get("/accounts", headers=headers)).status_code == 200
    assert check.asked == []


async def test_reading_never_looks_up_the_route(client, monkeypatch):
    """A read is answered before the route's path is looked up, so a lookup that fails never stops reading"""
    headers, user_id = await _sign_up(client)
    install_read_only_check(user_id)

    def failing_lookup(*_args) -> str:
        raise LookupError("The route is not in the table")

    monkeypatch.setattr("app.services.read_only.changes.full_path_template", failing_lookup)

    assert (await client.get("/accounts", headers=headers)).status_code == 200


async def test_a_check_that_raises_fails_the_change_as_a_server_fault(client):
    """A failing check lets no change through"""
    headers, _ = await _sign_up(client)

    async def failing(_user_id: uuid.UUID) -> None:
        raise ConnectionError("The check failed")

    set_read_only_check(failing)
    async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test") as failing_client:
        failed = await _create_account(failing_client, headers)

    assert failed.status_code == 500
    assert (await client.get("/accounts", headers=headers)).json() == [], "no account was added"


async def test_a_check_that_raises_fails_only_a_profile_change_it_is_asked_about(client):
    """A failing check fails a change of the main currency and saves nothing, while a change of name alone never asks it"""
    headers, _ = await _sign_up(client)

    async def failing(_user_id: uuid.UUID) -> None:
        raise ConnectionError("The check failed")

    set_read_only_check(failing)
    async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test") as failing_client:
        currency = await failing_client.patch("/me", json={"base_currency": "USD"}, headers=headers)
        renamed = await failing_client.patch("/me", json={"first_name": "Robin"}, headers=headers)

    assert currency.status_code == 500
    assert renamed.status_code == 200, renamed.text
    assert (await client.get("/me", headers=headers)).json()["base_currency"] == "CAD", "the main currency stayed"


async def test_replacing_the_sign_in_check_keeps_read_only(client):
    """Code that replaces the supported sign-in check, calling the original, still has a read-only user's change refused"""
    headers, user_id = await _sign_up(client)
    install_read_only_check(user_id)

    async def replacement(
        credentials: Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())],
        db: Annotated[AsyncSession, Depends(get_db)],
    ):
        return await get_authenticated_user(credentials, db)

    app.dependency_overrides[get_authenticated_user] = replacement
    try:
        response = await _create_account(client, headers)
    finally:
        del app.dependency_overrides[get_authenticated_user]

    assert (response.status_code, response.json()["detail"]) == (403, READ_ONLY_DETAIL)
