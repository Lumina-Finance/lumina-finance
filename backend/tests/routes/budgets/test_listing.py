from tests.routes.budgets._helpers import (
    _create_base_budget,
    _create_budget_instance,
    _create_category,
    _create_second_user,
)
from tests.routes.support import _create_user, _get_auth_header
from tests.routes.support.group_helpers import add_partner, seed_shared_base_budget

# --- GET /budgets ---


async def test_list_budgets_returns_200(client):
    """User with instances gets them back ordered by period_end desc, then base name."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    cat_id = await _create_category(client, headers)
    march_base = (await _create_base_budget(client, headers, name="March Budget", category_ids=[cat_id])).json()["id"]
    april_base = (await _create_base_budget(client, headers, name="April Budget", category_ids=[cat_id])).json()["id"]

    await _create_budget_instance(client, headers, march_base, period_start="2026-03-01")
    await _create_budget_instance(client, headers, april_base, period_start="2026-04-01")

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 2
    # Order: period_end desc — April (2026-04-30) comes before March (2026-03-31)
    assert data[0]["period_end"] == "2026-04-30"
    assert data[1]["period_end"] == "2026-03-31"


async def test_list_budgets_lists_only_the_latest_period_of_each_base(client):
    """A base with several periods lists its latest alone, whatever order the periods were created in."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    cat_id = await _create_category(client, headers)
    many_base = (await _create_base_budget(client, headers, name="Many periods", category_ids=[cat_id])).json()["id"]
    one_base = (await _create_base_budget(client, headers, name="One period", category_ids=[cat_id])).json()["id"]

    for period_start in ("2026-03-01", "2026-05-01", "2026-04-01"):
        await _create_budget_instance(client, headers, many_base, period_start=period_start)
    await _create_budget_instance(client, headers, one_base, period_start="2026-03-01")

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    assert sorted((row["base_budget"]["name"], row["period_start"]) for row in resp.json()) == [
        ("Many periods", "2026-05-01"),
        ("One period", "2026-03-01"),
    ]


async def test_list_budgets_empty(client):
    """User with no instances gets an empty list."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    assert resp.json() == []


async def test_list_budgets_includes_base_budget_embed(client):
    """Listed instances round-trip their own fields and embed the parent base budget."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_id = await _create_category(client, headers)
    base_resp = await _create_base_budget(client, headers, category_ids=[cat_id])
    base_budget_id = base_resp.json()["id"]
    await _create_budget_instance(client, headers, base_budget_id)

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    assert len(resp.json()) == 1
    row = resp.json()[0]
    assert row["period_start"] == "2026-03-01"
    assert row["period_end"] == "2026-03-31"
    assert row["overall_limit"] == 100000
    assert row["created_at"] is not None
    base = row["base_budget"]
    assert base["id"] == base_budget_id
    assert base["name"] == "March Budget"
    assert base["category_ids"] == [cat_id]


async def test_list_budgets_includes_shared_instances(client):
    """User sees the instances of their own budget and of one someone shares with them, each once."""
    headers = _get_auth_header(await _create_user(client))
    personal_base = (await _create_base_budget(client, headers)).json()["id"]
    await _create_budget_instance(client, headers, personal_base)
    partner_headers = await add_partner(client, headers)
    shared_base = await seed_shared_base_budget(client, partner_headers, headers, level="read")
    await _create_budget_instance(client, partner_headers, shared_base)

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    assert sorted(row["base_budget_id"] for row in resp.json()) == sorted([personal_base, shared_base])


async def test_list_budgets_excludes_other_users_instances(client):
    """User does not see another user's personal budget instances."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)
    other_headers, _ = await _create_second_user(client)

    base_resp = await _create_base_budget(client, headers)
    await _create_budget_instance(client, headers, base_resp.json()["id"])

    resp = await client.get("/budgets", headers=other_headers)

    assert resp.status_code == 200
    assert resp.json() == []


async def test_list_budgets_secondary_sort_by_base_name(client):
    """Instances with the same period_end are sorted alphabetically by base name."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_id = await _create_category(client, headers)
    zebra_base = (
        await _create_base_budget(
            client,
            headers,
            name="Zebra Budget",
            category_ids=[cat_id],
        )
    ).json()["id"]
    alpha_base = (
        await _create_base_budget(
            client,
            headers,
            name="Alpha Budget",
            category_ids=[cat_id],
        )
    ).json()["id"]

    await _create_budget_instance(client, headers, zebra_base)
    await _create_budget_instance(client, headers, alpha_base)

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 2
    assert data[0]["base_budget"]["name"] == "Alpha Budget"
    assert data[1]["base_budget"]["name"] == "Zebra Budget"


async def test_list_budgets_excludes_soft_deleted_categories(client):
    """The embedded base budget in each instance only lists currently-active categories."""
    signup_resp = await _create_user(client)
    headers = _get_auth_header(signup_resp)

    cat_keep = await _create_category(client, headers, name="Test Category A")
    cat_remove = await _create_category(client, headers, name="Test Category B")
    base_resp = await _create_base_budget(
        client,
        headers,
        category_ids=[cat_keep, cat_remove],
    )
    base_budget_id = base_resp.json()["id"]
    await _create_budget_instance(client, headers, base_budget_id)

    # Soft-delete cat_remove via PATCH on the base
    await client.patch(
        f"/base-budgets/{base_budget_id}",
        json={"category_ids": [cat_keep]},
        headers=headers,
    )

    resp = await client.get("/budgets", headers=headers)

    assert resp.status_code == 200
    assert resp.json()[0]["base_budget"]["category_ids"] == [cat_keep]


async def test_list_budgets_unauthenticated_returns_401(client):
    """Listing instances without auth returns 401."""
    resp = await client.get("/budgets")

    assert resp.status_code == 401
