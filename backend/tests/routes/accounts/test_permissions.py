"""What someone an account is shared with can do to it, at each level their access can have"""

import pytest

from tests.routes.support.group_helpers import promote_member, seed_account, setup_group_with_member, share_account

_NOT_OWNER = "Only an account's owner can delete it"


@pytest.fixture
async def shared(client):
    """Seed an owner, a member of their group and an account not shared yet, as (owner_headers, member_headers, member_id, account_id)"""
    owner_headers, member_headers, member_id, group_id = await setup_group_with_member(client)

    # Running the group gives no access to what its members own, so this changes no answer below
    await promote_member(group_id, member_id)
    return owner_headers, member_headers, member_id, await seed_account(client, owner_headers, name="Joint Checking")


async def test_an_account_not_shared_is_not_found_even_for_a_group_admin(client, shared):
    """An admin of the owner's group can't open, change, delete or list an account the owner hasn't shared with them"""
    _, headers, _, account_id = shared
    url = f"/accounts/{account_id}"

    answers = [
        await client.get(url, headers=headers),
        await client.patch(url, json={"name": "Hacked"}, headers=headers),
        await client.delete(url, headers=headers),
    ]

    assert [(answer.status_code, answer.json()["detail"]) for answer in answers] == [(404, "Account not found")] * 3
    assert (await client.get("/accounts", headers=headers)).json() == []


@pytest.mark.parametrize(("level", "can_write"), [("read", False), ("write", True)])
async def test_shared_account_reports_whether_the_member_can_write(client, shared, level, can_write):
    """The account and the account list both say what the level allows, archived or not, and running the group adds nothing"""
    owner_headers, headers, member_id, account_id = shared
    await share_account(owner_headers, account_id, member_id, level)

    for archived in (False, True):
        updated = await client.patch(f"/accounts/{account_id}", json={"is_archived": archived}, headers=owner_headers)
        assert updated.status_code == 200
        detail = await client.get(f"/accounts/{account_id}", headers=headers)
        listing = await client.get("/accounts", headers=headers)
        assert (detail.status_code, detail.json()["can_write"]) == (200, can_write)
        assert [(row["id"], row["can_write"]) for row in listing.json()] == [(account_id, can_write)]


@pytest.mark.parametrize(
    ("level", "status", "refusal", "left"),
    [("read", 403, "Insufficient permissions", ("Joint Checking", False)), ("write", 200, None, ("Renamed", True))],
)
async def test_only_write_access_edits_a_shared_account(client, shared, level, status, refusal, left):
    """Write access renames and archives the account as its owner can, and read access changes neither"""
    owner_headers, headers, member_id, account_id = shared
    await share_account(owner_headers, account_id, member_id, level)

    resp = await client.patch(f"/accounts/{account_id}", json={"name": "Renamed", "is_archived": True}, headers=headers)

    assert (resp.status_code, resp.json().get("detail")) == (status, refusal)
    account = (await client.get(f"/accounts/{account_id}", headers=owner_headers)).json()
    assert (account["name"], account["is_archived"]) == left


@pytest.mark.parametrize("level", ["read", "write"])
async def test_only_the_owner_deletes_an_account(client, shared, level):
    """No level lets someone else delete the account, and the owner still can"""
    owner_headers, headers, member_id, account_id = shared
    await share_account(owner_headers, account_id, member_id, level)

    refused = await client.delete(f"/accounts/{account_id}", headers=headers)

    assert (refused.status_code, refused.json()["detail"]) == (403, _NOT_OWNER)
    assert (await client.delete(f"/accounts/{account_id}", headers=owner_headers)).status_code == 204
