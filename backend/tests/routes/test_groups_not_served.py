"""The server serves no group or sharing routes and refuses a request that names a group, until groups are built

Shared groups are not built yet, so no group route is served, nor any route sharing an account or a
budget through one. A request that names a group is refused rather than made personal, since a
dropped field would quietly create a record the user did not ask for
"""

import pytest

from tests.routes.support import ACCOUNT_PAYLOAD, _create_user, _get_auth_header
from tests.routes.support.group_helpers import (
    create_group,
    seed_account,
    seed_base_budget,
    seed_group_tax_advantaged_category,
    setup_group_with_member,
)
from tests.routes.support.transaction_helpers import _get_system_category_id

GROUP_REFUSAL = "Shared groups aren't available yet. Please leave group_id out"

# Routes that answer 404 as any unknown path does, with the body each would have taken
GROUP_ROUTES = [
    ("GET", "/groups", None),
    ("POST", "/groups", {"name": "Smith Family"}),
    ("GET", "/groups/{group_id}", None),
    ("PATCH", "/groups/{group_id}", {"name": "Jones Family"}),
    ("DELETE", "/groups/{group_id}", None),
    ("GET", "/groups/{group_id}/members", None),
    ("POST", "/groups/{group_id}/members", {"user_id": "00000000-0000-0000-0000-000000000001"}),
    ("PATCH", "/groups/{group_id}/members/00000000-0000-0000-0000-000000000001", {"is_admin": True}),
    ("DELETE", "/groups/{group_id}/members/00000000-0000-0000-0000-000000000001", None),
]

# Routes sharing one of the user's own accounts or budgets, with the methods each would have answered
SHARING_ROUTES = [
    (method, f"/{records}/{{record_id}}/permissions{suffix}")
    for records in ("accounts", "base-budgets")
    for method, suffix in (("GET", ""), ("POST", ""), ("DELETE", "/00000000-0000-0000-0000-000000000001"))
]

# Each route that creates a record a group could own, with a personal request for it
CREATE_REQUESTS = [
    ("/accounts", ACCOUNT_PAYLOAD),
    ("/categories", {"name": "Shared Groceries", "kind": "expense"}),
    ("/tags", {"name": "Shared"}),
    ("/merchants", {"name": "Shared Store"}),
    (
        "/base-budgets",
        {
            "name": "Family Budget",
            "currency": "CAD",
            "recurrence_freq": "monthly",
            "recurrence_dom": 1,
            "category_ids": ["00000000-0000-0000-0000-000000000002"],
        },
    ),
    ("/tax-advantaged-categories", {"name": "Shared TFSA", "tax_treatment": "tax_free", "currency": "CAD"}),
]


@pytest.mark.parametrize(("method", "path", "body"), GROUP_ROUTES, ids=[f"{method} {path}" for method, path, _ in GROUP_ROUTES])
async def test_group_routes_answer_not_found_as_an_unknown_path_does(client, method, path, body):
    """No group or member route is served, even to a signed-in user naming a group they own"""
    headers = _get_auth_header(await _create_user(client))
    group_id = await create_group(client, headers)

    resp = await client.request(method, path.format(group_id=group_id), json=body, headers=headers)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Not Found"}


@pytest.mark.parametrize(("method", "path"), SHARING_ROUTES, ids=[f"{method} {path}" for method, path in SHARING_ROUTES])
async def test_sharing_routes_answer_not_found_as_an_unknown_path_does(client, method, path):
    """Nothing can be shared over the server yet, even by the owner of the account or budget with a member of their group"""
    headers, _, member_id, group_id = await setup_group_with_member(client)
    if path.startswith("/accounts"):
        record_id = await seed_account(client, headers)
    else:
        record_id = await seed_base_budget(client, headers, [await _get_system_category_id(client, headers)])
    body = {"group_id": group_id, "user_id": member_id, "level": "read"} if method == "POST" else None

    resp = await client.request(method, path.format(record_id=record_id), json=body, headers=headers)

    assert resp.status_code == 404
    assert resp.json() == {"detail": "Not Found"}


@pytest.mark.parametrize(("path", "payload"), CREATE_REQUESTS, ids=[path for path, _ in CREATE_REQUESTS])
async def test_creating_a_record_in_a_group_is_refused_naming_group_id_and_creates_nothing(client, path, payload):
    """A member of an existing group is refused when they name it, and no personal record appears instead"""
    headers = _get_auth_header(await _create_user(client))
    group_id = await create_group(client, headers)
    before = (await client.get(path, headers=headers)).json()

    resp = await client.post(path, json={**payload, "group_id": group_id}, headers=headers)

    assert resp.status_code == 422
    assert [(error["loc"], error["msg"]) for error in resp.json()["detail"]] == [(["body", "group_id"], GROUP_REFUSAL)]
    assert (await client.get(path, headers=headers)).json() == before


async def test_creating_an_account_with_no_group_stays_personal(client):
    """A request that leaves the group out, or sends null for it, still makes a personal record"""
    headers = _get_auth_header(await _create_user(client))

    left_out = await client.post("/accounts", json={**ACCOUNT_PAYLOAD, "name": "Left out"}, headers=headers)
    explicit_null = await client.post("/accounts", json={**ACCOUNT_PAYLOAD, "name": "Null", "group_id": None}, headers=headers)

    assert [left_out.status_code, explicit_null.status_code] == [201, 201]
    assert [left_out.json()["group_id"], explicit_null.json()["group_id"]] == [None, None]


async def test_moving_a_tax_advantaged_category_into_a_group_is_refused_and_leaves_it_personal(client):
    """An update is a way into a group too, so it is refused the same way as a create"""
    headers = _get_auth_header(await _create_user(client))
    group_id = await create_group(client, headers)
    created = await client.post(
        "/tax-advantaged-categories",
        json={"name": "Mine", "tax_treatment": "tax_free", "currency": "CAD"},
        headers=headers,
    )
    url = f"/tax-advantaged-categories/{created.json()['id']}"

    resp = await client.patch(url, json={"group_id": group_id}, headers=headers)

    assert resp.status_code == 422
    assert [(error["loc"], error["msg"]) for error in resp.json()["detail"]] == [(["body", "group_id"], GROUP_REFUSAL)]
    assert (await client.get(url, headers=headers)).json()["group_id"] is None


async def test_a_tax_advantaged_category_already_in_a_group_can_still_leave_it(client):
    """An explicit null still takes a category out of a group the category was already in"""
    headers = _get_auth_header(await _create_user(client))
    group_id = await create_group(client, headers)
    category_id = await seed_group_tax_advantaged_category(client, headers, group_id)
    url = f"/tax-advantaged-categories/{category_id}"
    assert (await client.get(url, headers=headers)).json()["group_id"] == group_id

    resp = await client.patch(url, json={"group_id": None}, headers=headers)

    assert resp.status_code == 200
    assert resp.json()["group_id"] is None
