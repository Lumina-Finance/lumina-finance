from tests.routes.support import sign_up_confirmed

NONEXISTENT_ID = "00000000-0000-0000-0000-000000000000"

TAG_PAYLOAD = {
    "name": "vacation",
}


async def _create_tag(client, headers, **overrides):
    """Create a tag via POST /tags

    Defaults: name="vacation"

    Args:
        client: The async test client
        headers: Auth headers for the requesting user
        **overrides: Fields to override in the default payload

    Returns:
        The HTTP response from the API
    """
    payload = {**TAG_PAYLOAD, **overrides}
    return await client.post("/tags", json=payload, headers=headers)


async def _create_second_user(client):
    """Sign up a second user for ownership-isolation tests

    Args:
        client: The async test client

    Returns:
        The HTTP response from the signup endpoint
    """
    return await sign_up_confirmed(
        client,
        {
            "email": "other@example.com",
            "password": "SecurePassword123!",
            "first_name": "Other",
            "tz": "America/Toronto",
            "base_currency": "CAD",
        },
    )
