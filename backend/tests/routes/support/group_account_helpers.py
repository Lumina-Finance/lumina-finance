"""Setup shared by the tests of accounts that belong to a group"""

from tests.routes.support.group_helpers import (
    seed_group_account,
    seed_group_category,
    seed_group_merchant,
    setup_group_with_member,
)


async def _setup_group_with_shared_account(client):
    """Seed a group with an admin, a member, a group account, a group category and a group merchant

    Args:
        client: The async test client

    Returns:
        Tuple of (admin_headers, member_headers, member_user_id,
                  group_id, account_id, category_id, merchant_id)
    """
    admin_headers, member_headers, member_user_id, group_id = await setup_group_with_member(client)
    account_id = await seed_group_account(client, admin_headers, group_id, name="Joint Checking")
    category_id = await seed_group_category(client, admin_headers, group_id, name="Group Groceries")
    merchant_id = await seed_group_merchant(client, admin_headers, group_id, "Group Costco")
    return admin_headers, member_headers, member_user_id, group_id, account_id, category_id, merchant_id


async def _grant_account_permission(client, admin_headers, account_id, user_id, level):
    """Grant an account permission to a user

    Args:
        client: The async test client
        admin_headers: Auth headers for a group admin
        account_id: UUID of the account
        user_id: UUID of the target user
        level: Permission level ("read", "write", "admin")
    """
    await client.post(
        f"/accounts/{account_id}/permissions",
        json={"user_id": user_id, "level": level},
        headers=admin_headers,
    )
