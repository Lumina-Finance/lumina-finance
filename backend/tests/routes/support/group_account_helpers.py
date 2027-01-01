"""Setup shared by the tests of accounts shared through a group"""

from tests.routes.support.group_helpers import seed_account, setup_group_with_member
from tests.routes.support.merchant_helpers import _get_system_merchant_id
from tests.routes.support.transaction_helpers import _get_system_category_id


async def _setup_group_with_shared_account(client):
    """Seed a group of two, and an account one of them owns and hasn't shared yet

    The category and merchant are built in, so both people can read them and use them

    Args:
        client: The async test client

    Returns:
        Tuple of (owner_headers, member_headers, member_user_id,
                  group_id, account_id, category_id, merchant_id)
    """
    owner_headers, member_headers, member_user_id, group_id = await setup_group_with_member(client)
    account_id = await seed_account(client, owner_headers, name="Joint Checking")
    category_id = await _get_system_category_id(client, owner_headers)
    merchant_id = await _get_system_merchant_id(client, owner_headers)
    return owner_headers, member_headers, member_user_id, group_id, account_id, category_id, merchant_id
