import uuid
from datetime import UTC, date, datetime, timedelta

from app.database import current_user_id_ctx
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.models.user import User
from app.services.transactions.listing import list_transaction_responses
from tests.conftest import ScopedSession, TestSession
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.query_cost_helpers import SLACK, _rows_read
from tests.routes.transactions._helpers import (
    _create_category,
    _create_merchant,
    _create_tag,
    _create_transaction,
    _setup_user_with_deps,
)

# --- Pagination ---


async def _user_id(client, headers) -> uuid.UUID:
    """Return the signed-in user's id"""
    return uuid.UUID((await client.get("/me", headers=headers)).json()["id"])


async def _seed_tied_ledger(client, headers, account_id) -> None:
    """Save 30 transactions in six runs of five sharing a date and a creation time, as an import saves them

    Within each run the rows tie on amount, then category, merchant, notes and tags in turn, and two
    rows tie on all of them, so every tie-breaker of the date order decides some place
    """
    user_id = await _user_id(client, headers)
    alpha = uuid.UUID((await _create_category(client, headers, name="Alpha")).json()["id"])
    beta = uuid.UUID((await _create_category(client, headers, name="Beta")).json()["id"])
    market = uuid.UUID((await _create_merchant(client, headers, name="Market")).json()["id"])
    shop = uuid.UUID((await _create_merchant(client, headers, name="Shop")).json()["id"])
    first_tag = uuid.UUID((await _create_tag(client, headers, name="first")).json()["id"])
    second_tag = uuid.UUID((await _create_tag(client, headers, name="second")).json()["id"])
    run_rows = (
        (-1000, alpha, market, "note-b", []),
        (-1000, alpha, market, "note-b", [second_tag]),
        (-1000, alpha, market, "note-b", []),
        (-1000, beta, None, None, [first_tag]),
        (-500, alpha, shop, "note-a", []),
    )
    tag_links = []
    async with TestSession() as session:
        for day in (date(2026, 3, 1), date(2026, 3, 2), date(2026, 3, 3)):
            for created_at in (datetime(2026, 3, 4, 9, tzinfo=UTC), datetime(2026, 3, 4, 10, tzinfo=UTC)):
                for amount, category_id, merchant_id, notes, tag_ids in run_rows:
                    transaction = Transaction(
                        id=uuid.uuid4(),
                        created_by_user_id=user_id,
                        account_id=account_id,
                        dt=day,
                        category_id=category_id,
                        merchant_id=merchant_id,
                        amount=amount,
                        currency="CAD",
                        notes=notes,
                        created_at=created_at,
                    )
                    session.add(transaction)
                    tag_links += [TransactionTag(transaction_id=transaction.id, tag_id=tag_id) for tag_id in tag_ids]
        # The tag links point at the transactions, so those are saved first
        await session.flush()
        session.add_all(tag_links)
        await session.commit()


async def _page_ids(client, headers, **params) -> list[str]:
    """Return the ids of one page of the transaction list"""
    resp = await client.get("/transactions", params=params, headers=headers)
    assert resp.status_code == 200
    return [transaction["id"] for transaction in resp.json()]


async def test_list_transactions_pages_follow_on_through_tied_rows(client):
    """Pages read one after another hold every transaction once, in the order of one page holding them all."""
    headers, account_id, _category_id = await _setup_user_with_deps(client)
    await _seed_tied_ledger(client, headers, uuid.UUID(account_id))

    for sort_order, filters, expected_count in (("desc", {}, 30), ("asc", {}, 30), ("desc", {"q": "note-b"}, 18)):
        whole = await _page_ids(client, headers, sort_order=sort_order, limit=50, **filters)
        assert len(whole) == expected_count, f"one page holds every matching transaction, {sort_order} {filters}"

        # Pages of four end inside the runs of five, at each place a tie-breaker decides
        paged = []
        for offset in range(0, expected_count + 4, 4):
            paged += await _page_ids(client, headers, sort_order=sort_order, limit=4, offset=offset, **filters)
        assert paged == whole, f"pages follow on from one another, {sort_order} {filters}"


async def _seed_tagged_days(client, email="test@example.com") -> uuid.UUID:
    """Sign up a user with 40 tagged transactions on the 40 days up to 1 March 2026, returning the user's id"""
    headers, account_id, category_id = await _setup_user_with_deps(client, email=email, name_prefix=email.split("@")[0])
    user_id = await _user_id(client, headers)
    tag_id = uuid.UUID((await _create_tag(client, headers, name="tagged")).json()["id"])
    tag_links = []
    async with TestSession() as session:
        for days_ago in range(40):
            transaction = Transaction(
                id=uuid.uuid4(),
                created_by_user_id=user_id,
                account_id=uuid.UUID(account_id),
                dt=date(2026, 3, 1) - timedelta(days=days_ago),
                category_id=uuid.UUID(category_id),
                amount=-1000,
                currency="CAD",
            )
            session.add(transaction)
            tag_links.append(TransactionTag(transaction_id=transaction.id, tag_id=tag_id))
        # The tag links point at the transactions, so those are saved first
        await session.flush()
        session.add_all(tag_links)
        await session.commit()
    return user_id


async def test_list_transactions_page_reads_the_tags_of_the_rows_near_it(client):
    """A page of a long ledger works out tag names for its own rows rather than every transaction."""
    user_id = await _seed_tagged_days(client)
    # Another user's tagged ledger sits beside it
    await _seed_tagged_days(client, email="other@example.com")

    identity_token = current_user_id_ctx.set(user_id)
    try:
        async with ScopedSession() as session:
            user = await session.get(User, user_id)
            before = await _rows_read(session, "transaction_tags")
            page = await list_transaction_responses(session, user, limit=5)
            tag_rows_read = await _rows_read(session, "transaction_tags") - before
    finally:
        current_user_id_ctx.reset(identity_token)

    assert [transaction.dt for transaction in page] == [date(2026, 3, 1) - timedelta(days=days_ago) for days_ago in range(5)]

    # Each row of the page has its tag read to order the page and twice more for its answer
    assert tag_rows_read <= 3 * len(page) + SLACK


async def test_list_transactions_pagination_limit(client):
    """Limit controls the number of returned transactions."""
    headers, account_id, category_id = await _setup_user_with_deps(client)

    for i in range(5):
        await _create_transaction(
            client,
            headers,
            account_id,
            category_id,
            amount=-(i + 1) * 1000,
            dt=f"2026-03-{i + 1:02d}",
        )

    # Default sort is dt desc, so we expect the 3 most recent (Mar 5, 4, 3)
    resp = await client.get("/transactions?limit=3", headers=headers)
    data = resp.json()
    assert len(data) == 3
    amounts = [t["amount"] for t in data]
    assert amounts == [-5000, -4000, -3000]


async def test_list_transactions_pagination_offset(client):
    """Offset skips the first N transactions."""
    headers, account_id, category_id = await _setup_user_with_deps(client)

    for i in range(5):
        await _create_transaction(
            client,
            headers,
            account_id,
            category_id,
            amount=-(i + 1) * 1000,
            dt=f"2026-03-{i + 1:02d}",
        )

    # Default sort is dt desc: [Mar 5, 4, 3, 2, 1]. Offset 3 skips first 3, leaving Mar 2 and 1
    resp = await client.get("/transactions?limit=3&offset=3", headers=headers)
    data = resp.json()
    assert len(data) == 2
    amounts = [t["amount"] for t in data]
    assert amounts == [-2000, -1000]


async def test_list_transactions_limit_zero_returns_422(client):
    """limit=0 is below the minimum and returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get("/transactions?limit=0", headers=headers)
    assert resp.status_code == 422


async def test_list_transactions_limit_over_max_returns_422(client):
    """limit=51 exceeds the maximum and returns 422."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get("/transactions?limit=51", headers=headers)
    assert resp.status_code == 422


async def test_list_transactions_includes_tag_ids(client):
    """List endpoint returns correct tag IDs and summaries for each transaction."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    tag_resp = await _create_tag(client, headers, name="listed-tag")
    tag_id = tag_resp.json()["id"]

    await _create_transaction(client, headers, account_id, category_id, tag_ids=[tag_id])
    await _create_transaction(client, headers, account_id, category_id)

    resp = await client.get("/transactions", headers=headers)

    tagged = [t for t in resp.json() if t["tag_ids"]]
    untagged = [t for t in resp.json() if not t["tag_ids"]]
    assert len(tagged) == 1
    assert tagged[0]["tag_ids"] == [tag_id]
    assert tagged[0]["tags"] == [{"id": tag_id, "group_id": None, "name": "listed-tag"}]
    assert len(untagged) == 1
    assert untagged[0]["tags"] == []
