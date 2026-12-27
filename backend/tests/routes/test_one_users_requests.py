"""One user's waiting requests leave the database to everyone else, and none of them waits long"""

import asyncio
import uuid

import pytest
from sqlalchemy import delete, event, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import database, dependencies, request_turns, statement_timeout
from app.config.database import DB_POOL_MAX_OVERFLOW, DB_POOL_SIZE
from app.database import create_serving_engine, get_db, stamp_request_identity
from app.main import app
from app.models.cache_state import UserCacheState
from app.models.category import Category
from app.models.merchant import Merchant
from app.models.tag import Tag
from app.request_turns import MAX_REQUESTS_PER_USER, RequestTurn
from app.statement_timeout import STATEMENT_TIMEOUT_DETAIL
from tests.conftest import TestSession, scoped_engine
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.import_rule_helpers import _create_rule, _make_merchant
from tests.routes.support.lock_helpers import _cancel_unfinished, _wait_until_waiting_on
from tests.routes.tags._helpers import _create_second_user, _create_tag

# One more than every connection a server process may open
_MORE_THAN_THE_POOL = DB_POOL_SIZE + DB_POOL_MAX_OVERFLOW + 1

# Longer than any wait here may take on a loaded host, and shorter than a request waits for a connection
_PROMPT_SECONDS = 20


@pytest.fixture
async def real_pool(monkeypatch):
    """Serve requests from the app's own kind of connection pool, at its real size, instead of a connection each"""
    engine = create_serving_engine(scoped_engine.url.render_as_string(hide_password=False))
    event.listen(engine.sync_engine, "begin", stamp_request_identity)
    monkeypatch.setattr(database, "async_session", async_sessionmaker(engine, expire_on_commit=False))
    monkeypatch.delitem(app.dependency_overrides, get_db)
    yield
    await engine.dispose()


@pytest.fixture
def count_sign_in_checks(monkeypatch):
    """Record each request that reaches the check of its access token"""
    checked = []
    original = dependencies.access_verification_key

    def record(token: str):
        checked.append(token)
        return original(token)

    monkeypatch.setattr(dependencies, "access_verification_key", record)
    return checked


async def test_creates_waiting_on_an_import_leave_another_user_their_page(client, real_pool, count_sign_in_checks, monkeypatch):
    """More creates of one name than there are connections wait on the save holding it, and someone else's accounts still load"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    other_headers = _get_auth_header(await _create_second_user(client))
    count_sign_in_checks.clear()

    # Longer than as shipped, so a loaded host still sees the page load while every create waits
    monkeypatch.setattr(statement_timeout, "_BRIEF_LOCK_WAIT", "5s")

    async with TestSession() as saving:
        saving.add(Tag(owner_id=uuid.UUID(signup.json()["user"]["id"]), name="Trip"))
        await saving.flush()
        saving_pid = await saving.scalar(select(func.pg_backend_pid()))
        creates = [asyncio.create_task(_create_tag(client, headers, name="Trip")) for _ in range(_MORE_THAN_THE_POOL)]
        try:
            async with asyncio.timeout(_PROMPT_SECONDS):
                while len(count_sign_in_checks) < _MORE_THAN_THE_POOL:
                    await asyncio.sleep(0.01)
                await _wait_until_waiting_on(saving_pid, asyncio.gather(*creates), waiters=MAX_REQUESTS_PER_USER)

                assert (await client.get("/accounts", headers=other_headers)).status_code == 200
                assert not any(create.done() for create in creates), "the page loaded while every create still waited"

                await asyncio.wait(creates, return_when=asyncio.FIRST_COMPLETED)
            await saving.commit()
            answers = [(answer.status_code, answer.json()["detail"]) for answer in await asyncio.gather(*creates)]
        finally:
            await _cancel_unfinished(creates)

    assert set(answers) == {(503, STATEMENT_TIMEOUT_DETAIL), (409, "Tag with this name already exists")}
    assert (await _create_tag(client, headers, name="Another trip")).status_code == 201


@pytest.mark.parametrize(("method", "path"), [("GET", "/accounts"), ("POST", "/auth/profile/delete/cancel")])
async def test_every_signed_in_request_waits_for_its_users_turn(client, monkeypatch, method, path):
    """Both ways a route learns who is asking take a turn first"""
    monkeypatch.setattr(request_turns, "MAX_REQUESTS_PER_USER", 1)
    signup = await _create_user(client)
    monkeypatch.setattr(request_turns, "DB_POOL_TIMEOUT_SECONDS", 0.05)
    held = RequestTurn()
    await held.take(uuid.UUID(signup.json()["user"]["id"]))

    waited = await client.request(method, path, headers=_get_auth_header(signup))
    held.end()
    answered = await client.request(method, path, headers=_get_auth_header(signup))

    assert (waited.status_code, waited.json()["detail"]) == (503, STATEMENT_TIMEOUT_DETAIL)
    assert answered.status_code != 503


@pytest.mark.parametrize("kind", ["tags", "categories", "merchants", "insights/saved-ranges", "import-rules", "base-budgets"])
async def test_a_create_gives_up_soon_on_a_save_holding_the_users_data(client, monkeypatch, kind):
    """An import that is saving holds the user's change marker until it ends, and a create doesn't wait for that"""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    merchant_id = await _make_merchant(client, headers)
    category = await client.post("/categories", json={"name": "Food", "kind": "expense"}, headers=headers)
    payloads = {
        "tags": {"name": "Trip"},
        "categories": {"name": "Trip", "kind": "expense"},
        "merchants": {"name": "Trip"},
        "insights/saved-ranges": {"name": "Trip", "amount": 6, "unit": "month"},
        "base-budgets": {
            "name": "Trip",
            "currency": "CAD",
            "recurrence_freq": "monthly",
            "recurrence_dom": 1,
            "category_ids": [category.json()["id"]],
        },
    }

    async def create():
        if kind == "import-rules":
            return await _create_rule(client, headers, merchant_id=merchant_id)
        return await client.post(f"/{kind}", json=payloads[kind], headers=headers)

    monkeypatch.setattr(statement_timeout, "_BRIEF_LOCK_WAIT", "100ms")
    async with TestSession() as saving:
        await saving.execute(select(UserCacheState).where(UserCacheState.user_id == uuid.UUID(signup.json()["user"]["id"])).with_for_update())
        async with asyncio.timeout(_PROMPT_SECONDS):
            refused = await create()

    assert (refused.status_code, refused.json()["detail"]) == (503, STATEMENT_TIMEOUT_DETAIL)
    saved = await create()
    assert saved.status_code == 201, saved.text


async def _create_merchant_while(client, headers, holder, **payload):
    """Send a merchant create, let the holder's transaction commit once the create waits on it, and return the answer"""
    holder_pid = await holder.scalar(select(func.pg_backend_pid()))
    creating = asyncio.create_task(client.post("/merchants", json=payload, headers=headers))
    try:
        await _wait_until_waiting_on(holder_pid, creating)
        await holder.commit()
        return await creating
    finally:
        await _cancel_unfinished([creating])


async def test_a_merchant_name_taken_while_its_create_waits_is_refused_as_taken(client):
    """The same name saved first by another request answers as a taken name, not as a server fault"""
    signup = await _create_user(client)
    async with TestSession() as holder:
        holder.add(Merchant(owner_id=uuid.UUID(signup.json()["user"]["id"]), name="Costco"))
        await holder.flush()

        refused = await _create_merchant_while(client, _get_auth_header(signup), holder, name="Costco")

    assert (refused.status_code, refused.json()["detail"]) == (409, "Merchant with this name already exists")


async def test_a_merchant_whose_default_category_goes_while_it_waits_is_not_called_a_taken_name(client):
    """Only the name's own clash reads as a taken name"""
    headers = _get_auth_header(await _create_user(client))
    category = (await client.post("/categories", json={"name": "Food", "kind": "expense"}, headers=headers)).json()
    async with TestSession() as holder:
        await holder.execute(delete(Category).where(Category.id == uuid.UUID(category["id"])))

        with pytest.raises(IntegrityError):
            await _create_merchant_while(client, headers, holder, name="Costco", default_category_id=category["id"])
