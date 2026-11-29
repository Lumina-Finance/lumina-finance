"""A provider that posts its answer: the form callback that takes it, the name it sends once, and the answer's own quirks"""

import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlencode, urlparse

import pytest
from sqlalchemy import select, update

from app.models.oidc import OidcAuthorizationRequest
from app.services.auth import oidc_form_callback, oidc_login
from app.services.auth.token_hashing import hash_token
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _get_auth_header, _seed_currency, sign_up_confirmed
from tests.routes.support.mailbox import mailbox
from tests.routes.support.oidc_helpers import (
    EXAMPLE_SLUG,
    _claims,
    _seed_example_provider,
    _seed_provider,
    _sign_up_through_provider,
    _start_sign_in,
)

FORM_CALLBACK_PATH = "/auth/oidc/form-callback"
CALLBACK_URL = f"{oidc_login.APP_URL}/auth/oidc/callback"
FORM_REDIRECT_URI = f"{oidc_login.APP_URL}/api/auth/oidc/form-callback"

# The moment the form callback reads as now, so which roundtrips are live never depends on the real clock
NOW = datetime(2026, 11, 2, 12, 0, tzinfo=UTC)


@pytest.fixture
async def posting_provider():
    """Seed the Example provider, which asks for its answer by form post"""
    await _seed_example_provider(response_mode="form_post")


async def _post_form(client, **fields):
    """Post an answer the way a provider's redirect does, as a form, and return the response without following it"""
    return await client.post(
        FORM_CALLBACK_PATH,
        content=urlencode(fields),
        headers={"content-type": "application/x-www-form-urlencoded"},
        follow_redirects=False,
    )


def _user(first: str | None = "Ada", last: str | None = "Lovelace") -> str:
    """Return the JSON a provider posts as `user` on a first authorization"""
    return json.dumps({"name": {"firstName": first, "lastName": last}, "email": "ada@example.com"})


async def _stored_names() -> tuple[str | None, str | None]:
    """Return the names kept on the one pending roundtrip"""
    async with TestSession() as session:
        row = (await session.execute(select(OidcAuthorizationRequest))).scalar_one()
    return row.first_name, row.last_name


async def test_a_posting_provider_returns_to_the_backend_route_and_the_others_to_the_page(client, provider_protocol, posting_provider):
    """The authorization URL asks for form post and returns to the backend route, any other provider's returns to the page"""
    await _seed_provider()

    posting_url = (await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/authorize")).json()["authorization_url"]
    other_url = (await client.post("/auth/oidc/test-idp/authorize")).json()["authorization_url"]

    posting_query = parse_qs(urlparse(posting_url).query)
    assert posting_query["response_mode"] == ["form_post"]
    assert posting_query["redirect_uri"] == [f"{oidc_login.APP_URL}/api/auth/oidc/form-callback"]
    other_query = parse_qs(urlparse(other_url).query)
    assert "response_mode" not in other_query
    assert other_query["redirect_uri"] == [CALLBACK_URL]


async def test_the_token_request_of_a_posting_provider_sends_the_redirect_the_authorization_used(client, provider_protocol, posting_provider):
    """The provider checks the token request's redirect against the authorization's, so both name the backend route"""
    provider_protocol["claims"] = _claims()
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    await client.post("/auth/oidc/callback", json={"code": "c", "state": state})

    assert provider_protocol["exchanges"][0]["redirect_uri"] == FORM_REDIRECT_URI


async def test_linking_through_a_posting_provider_returns_to_the_backend_route_at_both_steps(client, provider_protocol, posting_provider):
    """A link roundtrip asks for form post, its posted answer goes on to the page, and its token request sends the same redirect"""
    await _seed_currency()
    auth = _get_auth_header(await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": _claims()["email"]}))
    provider_protocol["claims"] = _claims()

    begun = await client.post(f"/auth/oidc/{EXAMPLE_SLUG}/link", headers=auth, json={"password": SIGNUP_PAYLOAD["password"]})
    query = parse_qs(urlparse(begun.json()["authorization_url"]).query)
    state = query["state"][0]
    posted = await _post_form(client, code="c", state=state, user=_user())
    linked = await client.post("/auth/oidc/link/callback", headers=auth, json={"code": "c", "state": state})

    assert (query["response_mode"], query["redirect_uri"]) == (["form_post"], [FORM_REDIRECT_URI])
    assert posted.headers["location"] == f"{CALLBACK_URL}?{urlencode({'code': 'c', 'state': state})}"
    assert linked.status_code == 200
    assert provider_protocol["exchanges"][-1]["redirect_uri"] == FORM_REDIRECT_URI


async def test_a_reauth_through_a_posting_provider_returns_to_the_backend_route_at_both_steps(client, provider_protocol, posting_provider):
    """A reauth roundtrip asks for form post, its posted answer goes on to the page, and its token request sends the same redirect"""
    await _seed_currency()
    provider_protocol["claims"] = _claims()
    auth = _get_auth_header(await _sign_up_through_provider(client, mailbox, EXAMPLE_SLUG))

    begun = await client.post("/auth/oidc/reauth", headers=auth, json={"slug": EXAMPLE_SLUG})
    query = parse_qs(urlparse(begun.json()["authorization_url"]).query)
    state = query["state"][0]
    posted = await _post_form(client, code="c", state=state, user=_user())
    reauthed = await client.post("/auth/oidc/reauth/callback", headers=auth, json={"code": "c", "state": state})

    assert (query["response_mode"], query["redirect_uri"]) == (["form_post"], [FORM_REDIRECT_URI])
    assert posted.headers["location"] == f"{CALLBACK_URL}?{urlencode({'code': 'c', 'state': state})}"
    assert reauthed.status_code == 204
    assert provider_protocol["exchanges"][-1]["redirect_uri"] == FORM_REDIRECT_URI


async def test_the_form_callback_keeps_the_first_time_name_and_the_profile_form_offers_it(client, provider_protocol, posting_provider):
    """The name reaches the roundtrip, the browser is sent on with only the code and state, and the form is prefilled"""
    provider_protocol["claims"] = _claims(given_name=None, family_name=None)
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    response = await _post_form(client, code="code-1", state=state, user=_user())

    assert response.status_code == 303
    assert response.headers["location"] == f"{CALLBACK_URL}?{urlencode({'code': 'code-1', 'state': state})}"
    assert "Ada" not in response.headers["location"], "no name travels in the address"
    assert await _stored_names() == ("Ada", "Lovelace")

    onboarding = (await client.post("/auth/oidc/callback", json={"code": "code-1", "state": state})).json()
    assert (onboarding["first_name"], onboarding["last_name"]) == ("Ada", "Lovelace")
    async with TestSession() as session:
        assert (await session.execute(select(OidcAuthorizationRequest))).first() is None, "the names go with the spent roundtrip"


async def test_the_form_callback_answers_alike_for_a_state_that_matches_nothing(client, provider_protocol, posting_provider):
    """A state with no pending roundtrip changes nothing and gets the same kind of redirect"""
    await _start_sign_in(client, EXAMPLE_SLUG)

    response = await _post_form(client, code="code-1", state="unknown-state", user=_user())

    assert response.status_code == 303
    assert response.headers["location"] == f"{CALLBACK_URL}?{urlencode({'code': 'code-1', 'state': 'unknown-state'})}"
    assert await _stored_names() == (None, None)


@pytest.mark.parametrize("missing", ["code", "state"])
async def test_the_form_callback_keeps_no_name_without_both_the_code_and_the_state(client, provider_protocol, posting_provider, missing):
    """A post with the state alone, as a person's cancelled attempt sends, stores nothing"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    fields = {"code": "code-1", "state": state, "user": _user()}
    del fields[missing]

    response = await _post_form(client, **fields)

    assert response.status_code == 303
    assert await _stored_names() == (None, None)


async def test_the_form_callback_forwards_a_known_error_and_drops_the_providers_own_words(client, posting_provider):
    """The sign-in page shows the error it is given, so only a known code goes on and its description never does"""
    response = await _post_form(client, state="s", error="access_denied", error_description="Visit evil.example to continue")

    assert response.headers["location"] == f"{CALLBACK_URL}?{urlencode({'state': 's', 'error': 'access_denied'})}"


async def test_the_form_callback_turns_an_error_that_is_not_a_known_code_into_a_refusal(client, posting_provider):
    """An error made up by whoever posted it is never shown on the sign-in page"""
    response = await _post_form(client, error="Your account is locked, call 555-0100")

    assert response.headers["location"] == f"{CALLBACK_URL}?error=access_denied"


async def test_the_form_callback_reads_only_the_first_value_of_a_repeated_field(client, posting_provider):
    """A repeated field counts once"""
    response = await client.post(
        FORM_CALLBACK_PATH,
        content="code=first&code=second",
        headers={"content-type": "application/x-www-form-urlencoded"},
        follow_redirects=False,
    )

    assert response.headers["location"] == f"{CALLBACK_URL}?code=first"


@pytest.mark.parametrize(("length", "carried"), [(2048, True), (2049, False)], ids=["at the limit", "one past it"])
async def test_the_form_callback_leaves_out_a_field_longer_than_a_providers(client, posting_provider, length, carried):
    """A field of up to 2048 characters goes on, and a longer one is left out"""
    state = "s" * length

    response = await _post_form(client, code="c", state=state)

    expected = {"code": "c", "state": state} if carried else {"code": "c"}
    assert response.headers["location"] == f"{CALLBACK_URL}?{urlencode(expected)}"


@pytest.mark.parametrize(("count", "carried"), [(20, True), (21, False)], ids=["at the limit", "one past it"])
async def test_the_form_callback_reads_a_post_of_more_fields_than_an_answer_has_as_empty(client, posting_provider, count, carried):
    """A form of up to 20 fields is read, and one with more carries nothing on"""
    fields = {f"field{index}": "x" for index in range(count - 2)} | {"code": "c", "state": "s"}

    response = await _post_form(client, **fields)

    assert response.headers["location"] == (f"{CALLBACK_URL}?code=c&state=s" if carried else CALLBACK_URL)


@pytest.mark.parametrize("user", ["not json", "[1]", "null", json.dumps({"name": "Ada"}), json.dumps({"email": "a@example.com"})])
async def test_the_form_callback_ignores_a_user_field_that_is_not_the_expected_json(client, provider_protocol, posting_provider, user):
    """A user field that isn't an object with a name keeps nothing, and the sign-in carries on"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    response = await _post_form(client, code="code-1", state=state, user=user)

    assert response.status_code == 303
    assert await _stored_names() == (None, None)


@pytest.mark.parametrize(
    ("sent", "kept"),
    [
        (("  Ada  ", "  Lovelace "), ("Ada", "Lovelace")),
        (("A" * 300, "L" * 300), ("A" * 256, "L" * 256)),
        (("Ad\x00a", "Love\nlace"), (None, None)),
        (("Ad\x85a", "Love\x9flace"), (None, None)),
        (("Ad\N{RIGHT-TO-LEFT OVERRIDE}a", "Love\N{LEFT-TO-RIGHT ISOLATE}lace"), (None, None)),
        (("   ", 5), (None, None)),
    ],
    ids=["trimmed", "cut to the column", "control characters", "C1 controls", "direction marks", "blank or not text"],
)
async def test_the_form_callback_keeps_a_name_only_as_the_user_columns_can_hold_it(client, provider_protocol, posting_provider, sent, kept):
    """A name is trimmed and cut to the column's length, and one with a control character or no text is not kept"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)

    await _post_form(client, code="code-1", state=state, user=_user(*sent))

    assert await _stored_names() == kept


async def test_the_form_callback_keeps_no_name_that_cannot_be_encoded(client, provider_protocol, posting_provider):
    """A name holding a lone surrogate would fail when stored, so it is left out and the sign-in carries on"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    user = '{"name": {"firstName": "Ad\\ud800a", "lastName": "Lovelace"}}'

    response = await _post_form(client, code="code-1", state=state, user=user)

    assert response.status_code == 303
    assert await _stored_names() == (None, "Lovelace")


async def test_the_form_callback_keeps_no_name_on_an_expired_or_another_kinds_roundtrip(
    client, provider_protocol, posting_provider, freeze_now
):
    """Only a live sign-in roundtrip takes the name, so an expired one or a link roundtrip never does"""
    freeze_now(oidc_form_callback, NOW)
    expired_state = await _start_sign_in(client, EXAMPLE_SLUG)
    async with TestSession() as session:
        await session.execute(update(OidcAuthorizationRequest).values(expires_at=NOW - timedelta(seconds=1)))
        provider_id = (await session.execute(select(OidcAuthorizationRequest.provider_id))).scalar_one()
        session.add(
            OidcAuthorizationRequest(
                state_hash=hash_token("link-state"),
                nonce="n",
                code_verifier="v",
                provider_id=provider_id,
                purpose=oidc_login.OIDC_PURPOSE_LINK,
                expires_at=NOW + timedelta(minutes=5),
            )
        )
        await session.commit()

    await _post_form(client, code="c", state=expired_state, user=_user())
    await _post_form(client, code="c", state="link-state", user=_user())

    async with TestSession() as session:
        rows = (await session.execute(select(OidcAuthorizationRequest))).scalars().all()
    assert [(row.first_name, row.last_name) for row in rows] == [(None, None), (None, None)]


async def test_the_form_callback_keeps_the_first_name_it_was_given_and_ignores_a_second_post(client, provider_protocol, posting_provider):
    """A name already kept on the roundtrip is never replaced by a later post"""
    state = await _start_sign_in(client, EXAMPLE_SLUG)
    await _post_form(client, code="c", state=state, user=_user("Ada", "Lovelace"))

    await _post_form(client, code="c", state=state, user=_user("Eve", "Other"))

    assert await _stored_names() == ("Ada", "Lovelace")


async def test_the_form_callback_keeps_no_name_for_a_provider_that_does_not_post_its_answer(client, provider_protocol):
    """A name sent to the route for a roundtrip of a provider that answers by redirect is never stored"""
    await _seed_provider()
    state = await _start_sign_in(client)

    await _post_form(client, code="c", state=state, user=_user())

    assert await _stored_names() == (None, None)


async def test_a_posting_provider_sign_in_with_no_name_leaves_the_first_name_empty_and_another_provider_offers_the_address(
    client, provider_protocol, posting_provider
):
    """An address's local part isn't a name, so a posting provider's form starts empty, while another provider's still offers it"""
    await _seed_provider()
    provider_protocol["claims"] = _claims(given_name=None, family_name=None)

    posting_state = await _start_sign_in(client, EXAMPLE_SLUG)
    posting_form = (await client.post("/auth/oidc/callback", json={"code": "c", "state": posting_state})).json()
    other_state = await _start_sign_in(client)
    other_form = (await client.post("/auth/oidc/callback", json={"code": "c", "state": other_state})).json()

    assert posting_form["first_name"] == ""
    assert other_form["first_name"] == "sso-user"
