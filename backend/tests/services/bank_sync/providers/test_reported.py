"""A provider's own message, passed on in one form for every provider

A message shown without its sender reads as the app's own words. One that repeats a key or a full
address would put a credential on screen, in an email and in the database
"""

from collections.abc import Callable

import httpx
import pytest

from app.services.bank_sync.providers.contract import FetchResult, ProviderError, ProviderErrorKind
from app.services.bank_sync.providers.reported import as_sentence, read_message, reported_error
from tests.services.bank_sync.providers.akahu import stand_ins as akahu
from tests.services.bank_sync.providers.enable_banking import stand_ins as enable_banking
from tests.services.bank_sync.providers.lunchflow import stand_ins as lunchflow
from tests.services.bank_sync.providers.pluggy import stand_ins as pluggy

_OWN_WORDS = "Fake Bank couldn't be reached"

type Answer = httpx.Response | Callable[[httpx.Request], httpx.Response]


def _reported(message: str | None, **kwargs) -> ProviderError:
    """Pass on a message from Fake Bank"""
    return reported_error(ProviderErrorKind.TEMPORARY, "Fake Bank", message, otherwise=_OWN_WORDS, **kwargs)


@pytest.mark.parametrize(
    ("message", "shown"),
    [
        ("Auth required", "Auth required"),
        ("  Auth\n required ", "Auth required"),
        ("Sign in at https://bank.example/login?token=abc123.", "Sign in at bank.example."),
        ("https://user:pass@bank.example:8443/access failed", "bank.example failed"),
        ("Open (https://bank.example/a/b) again", "Open (bank.example) again"),
    ],
    ids=["as-sent", "spacing", "address", "address-with-a-password", "address-in-brackets"],
)
def test_a_message_is_quoted_under_its_providers_name_with_any_address_cut_to_its_host(message, shown):
    """The words stay as sent, and an address, whose path or login may be a secret, keeps only its host"""
    assert _reported(message) == ProviderError(ProviderErrorKind.TEMPORARY, f'Reported by Fake Bank: "{shown}"', is_quoted=True)


@pytest.mark.parametrize("message", [None, "", "  \n", "The key sk-123 is unknown"], ids=["none", "empty", "blank", "repeats-the-key"])
def test_no_message_or_one_repeating_a_credential_leaves_the_apps_own_words(message):
    """The adapter's sentence shows unquoted, so it never reads as the provider's"""
    assert _reported(message, secrets=("sk-123", "")) == ProviderError(ProviderErrorKind.TEMPORARY, _OWN_WORDS)


def test_a_long_message_is_cut_inside_its_quotation_marks():
    """500 characters are kept, ending in an ellipsis and then the closing quotation mark"""
    reason = _reported("a" * 1_000).reason

    assert len(reason) == 500
    assert reason.startswith('Reported by Fake Bank: "aaa')
    assert reason.endswith('a…"')


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ('{"message": "Not found"}', "Not found"),
        ('{"error": "Not found"}', None),
        ('{"message": {"en": "Not found"}}', None),
        ('["Not found"]', None),
        ("<html>Not found</html>", None),
        ("", None),
    ],
    ids=["message", "code-alone", "not-text", "list", "html-page", "empty"],
)
def test_only_a_text_message_in_a_json_answer_is_read(body, message):
    """A page from the edge in front of a provider, or a body in another shape, holds no message to pass on"""
    assert read_message(httpx.Response(500, content=body.encode())) == message


@pytest.mark.parametrize(
    ("reason", "sentence"),
    [
        ('Reported by Fake Bank: "Auth required"', 'Reported by Fake Bank: "Auth required".'),
        ('Reported by Fake Bank: "Auth required."', 'Reported by Fake Bank: "Auth required."'),
        ("Fake Bank couldn't be reached", "Fake Bank couldn't be reached."),
    ],
)
def test_a_reason_gets_a_full_stop_only_where_its_words_end_with_none(reason, sentence):
    """Another sentence follows it in an email, so it ends once and never twice"""
    assert as_sentence(reason) == sentence


async def _ask_akahu(answer: Answer) -> FetchResult:
    """Fetch an account while Akahu answers the account list this way"""
    api = akahu.AkahuApi().serve("/accounts", answer)
    return await akahu.fetch(akahu.akahu_adapter(api.transport), "acc_chq")


async def _ask_pluggy(answer: Answer) -> FetchResult:
    """Fetch an account while Pluggy answers the item this way"""
    api = pluggy.PluggyApi().serve_sign_in().serve(f"/items/{pluggy.ITEM_ID}", answer)
    return await pluggy.fetch(pluggy.pluggy_adapter(api.transport), "acc-chk")


async def _list_pluggy_accounts(answer: Answer) -> FetchResult:
    """Fetch an account while Pluggy returns the item and answers the listing of its accounts this way"""
    api = pluggy.PluggyApi().serve_sign_in().serve(f"/items/{pluggy.ITEM_ID}", pluggy.item()).serve_accounts(pluggy.ITEM_ID, answer)
    return await pluggy.fetch(pluggy.pluggy_adapter(api.transport), "acc-chk")


async def _sign_in_to_pluggy(answer: Answer) -> FetchResult:
    """Fetch an account while Pluggy answers the exchange of the client ID and secret this way"""
    api = pluggy.PluggyApi().serve("/auth", answer)
    return await pluggy.fetch(pluggy.pluggy_adapter(api.transport), "acc-chk")


async def _ask_lunch_flow(answer: Answer) -> FetchResult:
    """List the accounts while Lunch Flow answers this way"""
    api = lunchflow.LunchFlowApi().serve("/accounts", answer)
    return await lunchflow.lunchflow_adapter(api.transport).discover(lunchflow.API_KEY, currency_exponents={"CAD": 2})


async def _ask_enable_banking(answer: Answer) -> FetchResult:
    """List the accounts while Enable Banking answers each balance this way"""
    api = enable_banking.EnableBankingApi()
    for uid in ("uid-checking", "uid-card"):
        api.serve_account(uid, balances=answer, transactions=enable_banking.transactions_body())
    adapter = enable_banking.enable_banking_adapter(api.transport)
    return await adapter.discover(enable_banking.CREDENTIAL, currency_exponents=enable_banking.EXPONENTS)


_PROVIDERS = pytest.mark.parametrize(
    ("ask", "provider"),
    [
        (_ask_akahu, "Akahu"),
        (_ask_pluggy, "Pluggy"),
        (_sign_in_to_pluggy, "Pluggy"),
        (_ask_lunch_flow, "Lunch Flow"),
        (_ask_enable_banking, "Enable Banking"),
    ],
    ids=["akahu", "pluggy", "pluggy-sign-in", "lunch-flow", "enable-banking"],
)


def _errors(result: FetchResult) -> set[ProviderError]:
    """Return each different failure a result reports, for the whole request or for an account"""
    return {result.request_error} if result.request_error is not None else set(result.account_errors.values())


@_PROVIDERS
@pytest.mark.parametrize(
    ("status", "kind"),
    [
        (400, ProviderErrorKind.UNKNOWN),
        (401, ProviderErrorKind.CREDENTIAL_REJECTED),
        (429, ProviderErrorKind.RATE_LIMITED),
        (500, ProviderErrorKind.TEMPORARY),
    ],
)
async def test_every_provider_passes_on_the_message_of_a_refused_request(ask, provider, status, kind):
    """Whatever the refusal means for the sync, the user reads what the provider said about it, under its name"""
    result = await ask(httpx.Response(status, json={"message": "Something went wrong", "error": "SOME_CODE"}))

    # Pluggy answers a client ID it can't read with a 400, so a sign-in's is a rejected key too
    expected = ProviderErrorKind.CREDENTIAL_REJECTED if ask is _sign_in_to_pluggy and status == 400 else kind
    assert _errors(result) == {ProviderError(expected, f'Reported by {provider}: "Something went wrong"', is_quoted=True)}


@pytest.mark.parametrize(
    ("ask", "secret"),
    [
        (_ask_akahu, akahu.APP_ID_TOKEN),
        (_ask_akahu, akahu.USER_ACCESS_TOKEN),
        (_ask_pluggy, pluggy.API_KEY),
        (_ask_pluggy, pluggy.ITEM_ID),
        (_list_pluggy_accounts, pluggy.ITEM_ID),
        (_sign_in_to_pluggy, pluggy.CLIENT_ID),
        (_sign_in_to_pluggy, pluggy.CLIENT_SECRET),
        (_ask_lunch_flow, lunchflow.API_KEY),
        (_ask_enable_banking, None),
    ],
    ids=[
        "akahu-app-token",
        "akahu-user-token",
        "pluggy-key",
        "pluggy-item",
        "pluggy-item-of-the-accounts",
        "pluggy-client-id",
        "pluggy-client-secret",
        "lunch-flow-key",
        "enable-banking-token",
    ],
)
async def test_an_error_answer_repeating_part_of_a_credential_shows_the_apps_own_words(ask, secret):
    """Each part of a credential a request holds keeps a message repeating it off the screen by itself"""

    def echo(request: httpx.Request) -> httpx.Response:
        """Refuse the request, naming the part. Enable Banking's token is signed for each request, so it is read from this one"""
        repeated = secret or request.headers["authorization"].removeprefix("Bearer ")
        return httpx.Response(500, json={"message": f"No access for {repeated}"})

    [error] = _errors(await ask(echo))

    assert error.is_quoted is False
    assert "No access" not in error.reason
