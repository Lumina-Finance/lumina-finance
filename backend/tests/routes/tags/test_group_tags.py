"""What members can read and change on a group's tags, seeded since no route creates them"""

from tests.routes.support import _create_user, _get_auth_header, sign_up_confirmed
from tests.routes.support.group_helpers import OUTSIDER_SIGNUP, create_group, seed_group_tag, setup_group_with_member
from tests.routes.tags._helpers import _create_tag

# --- Group tags: GET /tags ---


async def test_list_tags_with_group_filter_as_admin(client):
    """Admin passing group_id returns personal + that group's tags."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_tag(client, admin_headers, name="personal-tag")
    await seed_group_tag(client, admin_headers, group_id, "shared-tag")

    resp = await client.get(f"/tags?group_id={group_id}", headers=admin_headers)

    assert resp.status_code == 200
    names = {t["name"] for t in resp.json()}
    assert "personal-tag" in names
    assert "shared-tag" in names


async def test_list_tags_with_group_filter_as_member(client):
    """Non-admin member passing group_id also sees group tags."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)

    await seed_group_tag(client, admin_headers, group_id, "shared-tag")

    resp = await client.get(f"/tags?group_id={group_id}", headers=member_headers)

    assert resp.status_code == 200
    names = {t["name"] for t in resp.json()}
    assert "shared-tag" in names


async def test_list_tags_without_group_filter_excludes_group(client):
    """Without group_id filter, only personal tags are returned."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await _create_tag(client, admin_headers, name="personal-tag")
    await seed_group_tag(client, admin_headers, group_id, "shared-tag")

    resp = await client.get("/tags", headers=admin_headers)

    assert resp.status_code == 200
    names = {t["name"] for t in resp.json()}
    assert "personal-tag" in names
    assert "shared-tag" not in names


async def test_list_tags_group_filter_supports_search_and_pagination(client):
    """group_id, q, limit, and offset compose for lazy-loaded group tag pickers."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await seed_group_tag(client, admin_headers, group_id, "shared-alpha")
    await seed_group_tag(client, admin_headers, group_id, "shared-bravo")
    await seed_group_tag(client, admin_headers, group_id, "shared-charlie")
    await _create_tag(client, admin_headers, name="personal-shared")
    await _create_tag(client, admin_headers, name="private")

    first_page = await client.get(
        f"/tags?group_id={group_id}&q=shared&limit=2",
        headers=admin_headers,
    )
    second_page = await client.get(
        f"/tags?group_id={group_id}&q=shared&limit=2&offset=2",
        headers=admin_headers,
    )

    assert first_page.status_code == 200
    assert second_page.status_code == 200
    assert [tag["name"] for tag in first_page.json()] == ["personal-shared", "shared-alpha"]
    assert [tag["name"] for tag in second_page.json()] == ["shared-bravo", "shared-charlie"]


async def test_list_tags_group_filter_non_member_returns_404(client):
    """Non-member passing group_id filter returns 404."""
    _, _, _, group_id = await setup_group_with_member(client)
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/tags?group_id={group_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_get_group_tag_as_member(client):
    """Non-admin member can view a group tag."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")

    resp = await client.get(f"/tags/{tag_id}", headers=member_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "shared"
    assert resp.json()["group_id"] == group_id


async def test_get_group_tag_non_member_returns_404(client):
    """Non-member cannot view a group tag."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.get(f"/tags/{tag_id}", headers=outsider_headers)

    assert resp.status_code == 404


async def test_list_tags_with_group_filter_excludes_other_groups(client):
    """Tag created in Group A must not appear when listing with Group B's filter."""
    headers = _get_auth_header(await _create_user(client))
    group_a = await create_group(client, headers)
    group_b = await create_group(client, headers)

    await _create_tag(client, headers, name="personal-tag")
    await seed_group_tag(client, headers, group_a, "group-a-tag")
    await seed_group_tag(client, headers, group_b, "group-b-tag")

    resp = await client.get(f"/tags?group_id={group_b}", headers=headers)

    assert resp.status_code == 200
    data = resp.json()
    names = {t["name"] for t in data}
    assert len(data) == 2
    assert "personal-tag" in names
    assert "group-b-tag" in names
    assert "group-a-tag" not in names


# --- Group tags: PATCH /tags ---


async def test_patch_group_tag_null_name_leaves_record_unchanged(client):
    """Reject an administrator's null name without changing the group record"""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id)
    url = f"/tags/{tag_id}"
    original = (await client.get(url, headers=admin_headers)).json()

    resp = await client.patch(url, json={"name": None}, headers=admin_headers)

    assert resp.status_code == 422
    assert any(error["loc"] == ["body", "name"] for error in resp.json()["detail"])
    stored = await client.get(url, headers=admin_headers)
    assert stored.status_code == 200
    assert stored.json() == original


async def test_patch_group_tag_as_admin(client):
    """Admin can update a group tag."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "old-name")

    resp = await client.patch(f"/tags/{tag_id}", json={"name": "new-name"}, headers=admin_headers)

    assert resp.status_code == 200
    assert resp.json()["name"] == "new-name"


async def test_patch_group_tag_as_non_admin_returns_403(client):
    """Non-admin member cannot update a group tag."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")

    resp = await client.patch(f"/tags/{tag_id}", json={"name": "hacked"}, headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"

    # Verify the tag was not mutated
    get_resp = await client.get(f"/tags/{tag_id}", headers=admin_headers)
    assert get_resp.json()["name"] == "shared"


async def test_patch_group_tag_non_member_returns_404(client):
    """Non-member cannot see or update a group tag."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.patch(f"/tags/{tag_id}", json={"name": "hacked"}, headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Tag not found"


async def test_patch_group_tag_rename_to_duplicate_returns_409(client):
    """Renaming a group tag to an existing group tag name returns 409."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await seed_group_tag(client, admin_headers, group_id, "alpha")
    tag_id = await seed_group_tag(client, admin_headers, group_id, "beta")

    resp = await client.patch(f"/tags/{tag_id}", json={"name": "alpha"}, headers=admin_headers)

    assert resp.status_code == 409
    assert "already exists" in resp.json()["detail"]


async def test_patch_group_tag_rename_to_a_names_other_capitals_returns_409(client):
    """Renaming a group tag onto another group tag's name in other capitals is refused."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)

    await seed_group_tag(client, admin_headers, group_id, "Alpha")
    tag_id = await seed_group_tag(client, admin_headers, group_id, "beta")

    resp = await client.patch(f"/tags/{tag_id}", json={"name": "ALPHA"}, headers=admin_headers)

    assert resp.status_code == 409
    assert resp.json()["detail"] == "Tag with this name already exists"


# --- Group tags: DELETE /tags ---


async def test_delete_group_tag_as_admin(client):
    """Admin can delete a group tag."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "to-delete")

    resp = await client.delete(f"/tags/{tag_id}", headers=admin_headers)

    assert resp.status_code == 204

    get_resp = await client.get(f"/tags/{tag_id}", headers=admin_headers)
    assert get_resp.status_code == 404


async def test_delete_group_tag_as_non_admin_returns_403(client):
    """Non-admin member cannot delete a group tag."""
    admin_headers, member_headers, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")

    resp = await client.delete(f"/tags/{tag_id}", headers=member_headers)

    assert resp.status_code == 403
    assert resp.json()["detail"] == "Admin role required"

    # Verify the tag still exists
    get_resp = await client.get(f"/tags/{tag_id}", headers=admin_headers)
    assert get_resp.status_code == 200


async def test_delete_group_tag_non_member_returns_404(client):
    """Non-member cannot see or delete a group tag."""
    admin_headers, _, _, group_id = await setup_group_with_member(client)
    tag_id = await seed_group_tag(client, admin_headers, group_id, "shared")
    outsider_headers = _get_auth_header(await sign_up_confirmed(client, OUTSIDER_SIGNUP))

    resp = await client.delete(f"/tags/{tag_id}", headers=outsider_headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "Tag not found"
