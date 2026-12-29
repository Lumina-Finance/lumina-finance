"""SimpleFIN error mapping tests

Guards which accounts stop, retry or carry on when SimpleFIN Bridge reports a problem. A wrong
mapping either stops a working connection or keeps sending requests Bridge has refused. That can
get the user's token disabled. The fake SimpleFIN Bridge produces each problem it can, and a recording
stand-in answers the rest
"""

import asyncio
import json
import logging
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.http_client import MAX_RESPONSE_BYTES
from app.services.bank_sync import outbound
from app.services.bank_sync.outbound import IpAddress, OutboundGuard
from app.services.bank_sync.provider_requests import is_quota_spent
from app.services.bank_sync.providers.contract import FetchResult, ProviderError, ProviderErrorKind
from app.services.bank_sync.providers.simplefin.adapter import SimpleFinAdapter
from tests.fake_simplefin_bridge import FakeBridgeTransport
from tests.services.bank_sync.providers.simplefin.stand_ins import ACCESS_URL, SIMPLEFIN_BRIDGE_ORIGIN, FakeBridgeScenario, simplefin_adapter
from tests.services.bank_sync.stand_ins import RecordingBridge, Responder, answer_with, fail_with

_ALL_ACCOUNTS = ("ACT-chequing", "ACT-savings", "ACT-visa")

_CREDENTIAL_REJECTED = ProviderErrorKind.CREDENTIAL_REJECTED
_BANK_LOGIN_NEEDED = ProviderErrorKind.BANK_LOGIN_NEEDED
_RATE_LIMITED = ProviderErrorKind.RATE_LIMITED
_TEMPORARY = ProviderErrorKind.TEMPORARY
_UNKNOWN = ProviderErrorKind.UNKNOWN

_UNREACHABLE = "SimpleFIN Bridge couldn't be reached"
_UNREADABLE = "SimpleFIN Bridge sent a response Lumina Finance couldn't read"

# The fake Bridge's quota warning
_FAKE_QUOTA_WARNING = "You are making too many requests. Make fewer requests or this access token may be disabled"


def _quoted(kind: ProviderErrorKind, message: str) -> ProviderError:
    """The failure for a message SimpleFIN Bridge sent, quoted so the user can tell its words from the app's"""
    return ProviderError(kind, f'Reported by SimpleFIN: "{message}"', is_quoted=True)


async def _fetch(adapter: SimpleFinAdapter, access_url: str = ACCESS_URL) -> FetchResult:
    """Fetch every Harbour account once through the adapter"""
    return await adapter.fetch(
        access_url,
        account_ids=_ALL_ACCOUNTS,
        start=datetime(2026, 9, 1, tzinfo=UTC),
        end=datetime(2026, 10, 1, tzinfo=UTC),
        include_pending=True,
        timezone=ZoneInfo("America/Toronto"),
        currency_exponents={"USD": 2},
    )


async def _fetch_from(scenario: FakeBridgeScenario, *problems: dict[str, Any], fault: str | None = None) -> FetchResult:
    """Claim the scenario, give every response the problems and fault, and fetch every Harbour account once"""
    adapter = simplefin_adapter(FakeBridgeTransport())
    access_url = await adapter.claim_setup_token(scenario.setup_token)
    for problem in problems:
        await scenario.change("POST", "/errors", problem)
    if fault:
        await scenario.change("PUT", "/fault", {"kind": fault})
    return await _fetch(adapter, access_url)


@pytest.mark.parametrize(
    ("fault", "error"),
    [
        ("html_error", ProviderError(_TEMPORARY, _UNREACHABLE)),
        ("timeout", ProviderError(_TEMPORARY, "SimpleFIN Bridge did not respond in time")),
        ("rate_limited", ProviderError(_RATE_LIMITED, "SimpleFIN Bridge asked Lumina Finance to make fewer requests")),
        ("payment_required", ProviderError(ProviderErrorKind.PAYMENT_REQUIRED, "SimpleFIN Bridge reports a payment problem")),
    ],
    ids=["403-html", "timeout", "429", "402"],
)
async def test_bridge_fault_fails_every_account_with_its_typed_error(scenario: FakeBridgeScenario, monkeypatch, fault, error):
    """An edge error page, no answer in time, a 429 or a 402 fails the whole request, keeping nothing from it"""
    # Short enough that the timeout fault doesn't hold the test for the full read timeout
    monkeypatch.setattr(outbound, "REQUEST_TIMEOUT", httpx.Timeout(1.0, connect=5.0))
    await scenario.add_harbour_accounts()

    result = await _fetch_from(scenario, fault=fault)

    assert result.request_error == error
    assert result.accounts == ()


async def test_revoked_access_needs_reconnecting(scenario: FakeBridgeScenario):
    """The Bridge's plain 403 for a revoked Access URL means only a new connection can sync"""
    await scenario.add_harbour_accounts()
    adapter = simplefin_adapter(FakeBridgeTransport())
    access_url = await adapter.claim_setup_token(scenario.setup_token)
    await scenario.change("POST", "/revoke")

    result = await _fetch(adapter, access_url)

    assert result.request_error == ProviderError(_CREDENTIAL_REJECTED, "SimpleFIN Bridge rejected the stored access credential")
    assert result.accounts == ()


def _account_set_answer(*, conn_id: str = "CON-harbour", balance_date: int = 1791115200) -> Responder:
    """Return a responder answering with Everyday Chequing under a login that may not be listed, at a balance time"""
    account = {
        "id": "ACT-chequing",
        "name": "Everyday Chequing",
        "conn_id": conn_id,
        "currency": "USD",
        "balance": "2510.75",
        "balance-date": balance_date,
    }
    body = {"errlist": [], "connections": [{"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"}], "accounts": [account]}
    return _json_answer(body)


def _json_answer(body: dict[str, Any]) -> Responder:
    """Return a responder answering every request with the body as JSON"""
    return answer_with(200, json.dumps(body).encode(), "application/json")


@pytest.mark.parametrize(
    ("respond", "error"),
    [
        (answer_with(503, b"Service Unavailable"), ProviderError(_TEMPORARY, _UNREACHABLE)),
        (fail_with(httpx.ConnectError), ProviderError(_TEMPORARY, _UNREACHABLE)),
        (answer_with(200, b"Service temporarily unavailable"), ProviderError(_UNKNOWN, _UNREADABLE)),
        (answer_with(200, b"x" * (MAX_RESPONSE_BYTES + 1)), ProviderError(_UNKNOWN, _UNREADABLE)),
        (answer_with(404, b"Not Found"), ProviderError(_UNKNOWN, _UNREADABLE)),
        (answer_with(302, b""), ProviderError(_UNKNOWN, _UNREADABLE)),
        (_account_set_answer(conn_id="CON-not-listed"), ProviderError(_UNKNOWN, _UNREADABLE)),
        (_account_set_answer(balance_date=10**20), ProviderError(_UNKNOWN, _UNREADABLE)),
    ],
    ids=["5xx", "connection-failed", "not-json", "too-large", "other-status", "redirect", "unlisted-login", "stamp-out-of-range"],
)
async def test_failed_request_fails_every_account_with_its_typed_error(respond, error):
    """A server error, a transport failure, an unusable body or an unexpected status keeps nothing from the response"""
    result = await _fetch(simplefin_adapter(RecordingBridge(respond).transport))

    assert result.request_error == error
    assert result.accounts == ()


async def test_access_url_on_a_server_no_longer_allowed_fails_without_reading_as_rejected():
    """The environment no longer allows the connection's server, or a development instance allows only its fake Bridge

    Nothing is sent, and the failure isn't a rejected credential. That would stop the connection
    and email its owner to reconnect, a real user included on a development instance restored from
    production
    """
    bridge = RecordingBridge()

    result = await _fetch(simplefin_adapter(bridge.transport), "https://user:pass@intranet.example/simplefin")

    assert result.request_error == ProviderError(_UNKNOWN, "This Lumina Finance server is not set up to contact intranet.example")
    assert bridge.requests == []


async def test_bridge_whose_name_never_resolves_couldnt_be_reached(monkeypatch):
    """A lookup that runs out of time never reached the Bridge, so it reads as unreachable rather than slow"""
    monkeypatch.setattr(outbound, "REQUEST_TIMEOUT", httpx.Timeout(30.0, connect=0.05))

    async def hang(host: str, port: int) -> list[IpAddress]:
        """Never answer, as a resolver whose server has gone quiet"""
        await asyncio.Event().wait()
        return []

    bridge = RecordingBridge()
    adapter = SimpleFinAdapter(OutboundGuard([SIMPLEFIN_BRIDGE_ORIGIN], resolve=hang, transport=bridge.transport))

    # Bounded, so a lookup left unlimited fails the test rather than hanging it
    async with asyncio.timeout(5):
        result = await _fetch(adapter)

    assert result.request_error == ProviderError(_TEMPORARY, _UNREACHABLE)
    assert bridge.requests == []


async def test_bridge_resolving_privately_is_a_temporary_failure_logged_by_host(caplog):
    """A private DNS answer is refused and retried later, with a warning naming only the host"""
    bridge = RecordingBridge()

    result = await _fetch(simplefin_adapter(bridge.transport, "10.0.4.2"))

    assert result.request_error == ProviderError(_TEMPORARY, _UNREACHABLE)
    assert bridge.requests == []
    [warning] = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert "beta-bridge.simplefin.org" in warning.getMessage()


@pytest.mark.parametrize(
    ("problem", "error"),
    [
        (
            {"code": "gen.auth", "msg": "Your access token is no longer valid. Create a new setup token to reconnect."},
            _quoted(_CREDENTIAL_REJECTED, "Your access token is no longer valid. Create a new setup token to reconnect."),
        ),
        ({"code": "con.auth", "msg": ""}, ProviderError(_BANK_LOGIN_NEEDED, "SimpleFIN Bridge says your bank needs you to sign in again")),
        (
            {"code": "gen.api", "msg": "SimpleFIN Bridge is having trouble right now. Try again later."},
            _quoted(_TEMPORARY, "SimpleFIN Bridge is having trouble right now. Try again later."),
        ),
        (
            {"code": "org.unsupported", "msg": "Harbour Bank is no longer supported."},
            _quoted(_UNKNOWN, "Harbour Bank is no longer supported."),
        ),
    ],
    ids=["gen-auth", "con-naming-no-login", "gen-api-trouble", "unknown-prefix"],
)
async def test_problem_affecting_the_whole_request_fails_every_account(scenario: FakeBridgeScenario, problem, error):
    """The reason quotes Bridge's own message, or is a general one of the app's, with no quotation marks, when it sends none"""
    await scenario.add_harbour_accounts()

    result = await _fetch_from(scenario, problem)

    assert result.request_error == error
    assert result.accounts == ()


@pytest.mark.parametrize(
    ("problem", "error"),
    [
        ({"code": "act.sync", "msg": "An account couldn't be updated."}, _quoted(_UNKNOWN, "An account couldn't be updated.")),
    ],
    ids=["act-naming-no-account"],
)
async def test_problem_answering_a_fetch_with_no_data_refuses_every_account_asked_for(scenario: FakeBridgeScenario, problem, error):
    """The Bridge answered with no accounts and a problem naming the dates or an account, so each account asked for carries it

    Any other problem, such as maintenance, fails the whole request like a Bridge that can't be reached
    """
    await scenario.add_harbour_accounts()

    result = await _fetch_from(scenario, problem)

    assert result.request_error is None
    assert result.account_errors == dict.fromkeys(_ALL_ACCOUNTS, error)
    assert result.accounts == ()


async def test_most_serious_of_competing_problems_fails_the_request(scenario: FakeBridgeScenario):
    """A rejected credential outranks a Bridge error that came first, since retrying can't fix it"""
    await scenario.add_harbour_accounts()

    result = await _fetch_from(
        scenario,
        {"code": "gen.api", "msg": "SimpleFIN Bridge is having trouble right now. Try again later."},
        {"code": "gen.auth", "msg": "Your access token is no longer valid. Create a new setup token to reconnect."},
    )

    assert result.request_error == _quoted(_CREDENTIAL_REJECTED, "Your access token is no longer valid. Create a new setup token to reconnect.")


async def test_problem_without_account_data_fails_every_account(scenario: FakeBridgeScenario):
    """An unknown general code with no accounts beside it is an unknown failure"""
    result = await _fetch_from(scenario, {"code": "gen.maintenance", "msg": "SimpleFIN Bridge is down for maintenance until 02:00 UTC."})

    assert result.request_error == _quoted(_UNKNOWN, "SimpleFIN Bridge is down for maintenance until 02:00 UTC.")


async def test_quota_warning_without_account_data_is_rate_limited(scenario: FakeBridgeScenario):
    """A quota warning that comes back alone keeps nothing, and the day's requests count as spent"""
    await scenario.add_harbour_accounts()

    result = await _fetch_from(scenario, fault="quota_warning_without_data")

    assert result.request_error == _quoted(_RATE_LIMITED, _FAKE_QUOTA_WARNING)
    assert result.accounts == ()


@pytest.mark.parametrize("names_an_account", [False, True], ids=["naming-the-login", "naming-the-login-and-an-account"])
async def test_bank_login_problem_stops_only_that_logins_accounts(scenario: FakeBridgeScenario, names_an_account):
    """con.auth for the Harbour Bank login stops Everyday Chequing and Online Savings, even when it names one, while Rewards Visa syncs"""
    await scenario.add_harbour_accounts()
    visa = {"id": "TRN-streaming", "posted": "2026-09-15", "amount": "-15.99", "description": "STREAMFLIX.COM"}
    await scenario.change("POST", "/accounts/ACT-visa/transactions", {"transactions": [visa]})
    problem = {"code": "con.auth", "msg": "Harbour Bank needs you to sign in again.", "conn_id": "CON-harbour"}

    result = await _fetch_from(scenario, problem | ({"account_id": "ACT-chequing"} if names_an_account else {}))

    assert result.request_error is None
    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, "Harbour Bank needs you to sign in again.")}
    assert result.account_errors == {}
    assert result.warnings == ()
    assert {account.external_id: account.login_key for account in result.accounts} == {
        "ACT-chequing": "CON-harbour",
        "ACT-savings": "CON-harbour",
        "ACT-visa": "CON-harbourline",
    }
    assert [record.external_id for record in result.accounts[2].records] == ["TRN-streaming"]


async def test_bank_login_problem_with_no_accounts_beside_it_still_needs_signing_in(scenario: FakeBridgeScenario):
    """con.auth with nothing listed asks for its login's sign-in, and warns so no absent bank account is read as gone"""
    problem = {"code": "con.auth", "msg": "Harbour Bank needs you to sign in again.", "conn_id": "CON-harbour"}

    result = await _fetch_from(scenario, problem)

    error = _quoted(_BANK_LOGIN_NEEDED, "Harbour Bank needs you to sign in again.")
    assert result.request_error is None
    assert result.login_errors == {"CON-harbour": error}
    assert result.warnings == (error,)


async def test_account_problem_fails_only_that_account(scenario: FakeBridgeScenario):
    """An act error for Rewards Visa fails it, and the other accounts sync"""
    await scenario.add_harbour_accounts()
    problem = {"code": "act.sync", "msg": "Rewards Visa couldn't be updated.", "conn_id": "CON-harbourline", "account_id": "ACT-visa"}

    result = await _fetch_from(scenario, problem)

    assert result.request_error is None
    assert result.account_errors == {"ACT-visa": _quoted(_UNKNOWN, "Rewards Visa couldn't be updated.")}
    assert result.login_errors == {}
    assert len(result.accounts) == 3


async def test_unknown_subcode_takes_its_prefixs_meaning(scenario: FakeBridgeScenario):
    """An unfamiliar con code still needs the bank sign-in, and an unfamiliar act code still fails its account"""
    await scenario.add_harbour_accounts()

    result = await _fetch_from(
        scenario,
        {"code": "con.security_code", "msg": "Harbour Bank wants a security code.", "conn_id": "CON-harbour"},
        {"code": "act.closing", "msg": "Rewards Visa is being closed.", "conn_id": "CON-harbourline", "account_id": "ACT-visa"},
    )

    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, "Harbour Bank wants a security code.")}
    assert result.account_errors == {"ACT-visa": _quoted(_UNKNOWN, "Rewards Visa is being closed.")}


@pytest.mark.parametrize(
    ("problem", "fault", "warnings"),
    [
        (
            {"code": "gen.maintenance", "msg": "Some banks may be slow to update tonight."},
            None,
            (_quoted(_UNKNOWN, "Some banks may be slow to update tonight."),),
        ),
        # SimpleFIN's own demo Bridge answers a request over 45 days with the whole history and this note
        (
            {"code": "gen.api", "msg": "Requested date range exceeds recommended range of 45 days. In the future, this may be capped."},
            None,
            (_quoted(_UNKNOWN, "Requested date range exceeds recommended range of 45 days. In the future, this may be capped."),),
        ),
        (None, "quota_warning", (_quoted(_RATE_LIMITED, _FAKE_QUOTA_WARNING),)),
    ],
    ids=["unknown-general-code", "range-over-recommended", "quota-warning"],
)
async def test_general_warning_beside_data_keeps_the_data(scenario: FakeBridgeScenario, problem, fault, warnings):
    """An unknown general code, a note about the date range or a quota warning that arrives with accounts is recorded, and they sync"""
    await scenario.add_harbour_accounts()

    result = await _fetch_from(scenario, *([problem] if problem else []), fault=fault)

    assert result.request_error is None
    assert result.warnings == warnings
    assert result.account_errors == {}
    assert result.login_errors == {}
    assert [account.external_id for account in result.accounts] == list(_ALL_ACCOUNTS)


@pytest.mark.parametrize(
    ("message", "kind"),
    [
        ("You have hit today's refresh limit for this token", _RATE_LIMITED),
        ("Rate limit reached. Please wait before refreshing", _RATE_LIMITED),
        ("Harbour Bank needs you to sign in again.", _UNKNOWN),
    ],
    ids=["refresh-limit", "rate-limit", "sign-in"],
)
async def test_message_only_in_the_older_errors_list_is_a_warning_beside_the_data(message, kind):
    """Servers that send only plain messages have their quota warnings and other problems kept beside the data"""
    body = {
        "errors": [message],
        "connections": [{"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"}],
        "accounts": [
            {
                "id": "ACT-chequing",
                "name": "Everyday Chequing",
                "conn_id": "CON-harbour",
                "currency": "USD",
                "balance": "2510.75",
                "balance-date": 1791115200,
            }
        ],
    }

    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    assert result.warnings == (_quoted(kind, message),)
    assert [account.external_id for account in result.accounts] == ["ACT-chequing"]


async def test_quota_warning_in_the_older_errors_list_beside_errlist_is_still_recognised():
    """A refresh-limit message only the older list carries, beside a sign-in problem for another login, counts the day as spent"""
    message = "You have hit today's refresh limit for this token"
    body = {
        "errors": [message],
        "errlist": [{"code": "con.auth", "msg": "Harbour Bank needs you to sign in again.", "conn_id": "CON-harbour"}],
        "connections": [
            {"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"},
            {"conn_id": "CON-harbourline", "name": "Harbourline Card Services", "org_id": "ORG-harbourline"},
        ],
        "accounts": [
            {
                "id": "ACT-visa",
                "name": "Rewards Visa",
                "conn_id": "CON-harbourline",
                "currency": "USD",
                "balance": "-640.12",
                "balance-date": 1791115200,
            }
        ],
    }

    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    assert result.warnings == (_quoted(_RATE_LIMITED, message),)
    assert is_quota_spent(result)
    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, "Harbour Bank needs you to sign in again.")}
    assert [account.external_id for account in result.accounts] == ["ACT-visa"]


def _two_bank_answer(*, errors: list[str], errlist: list[dict[str, Any]], harbour_name: str = "Harbour Bank") -> Responder:
    """Return a responder listing one account at Harbour Bank and one at Harbourline Card Services, beside the problems given"""
    account = {"currency": "USD", "balance": "2510.75", "balance-date": 1791115200}
    return _json_answer(
        {
            "errors": errors,
            "errlist": errlist,
            "connections": [
                {"conn_id": "CON-harbour", "name": harbour_name, "org_id": "ORG-harbour"},
                {"conn_id": "CON-harbourline", "name": "Harbourline Card Services", "org_id": "ORG-harbourline"},
            ],
            "accounts": [
                account | {"id": "ACT-chequing", "name": "Everyday Chequing", "conn_id": "CON-harbour"},
                account | {"id": "ACT-visa", "name": "Rewards Visa", "conn_id": "CON-harbourline"},
            ],
        }
    )


_ATTENTION_MESSAGE = "Connection to Harbour Bank may need attention"


@pytest.mark.parametrize(
    ("errors", "errlist", "harbour_name"),
    [
        ([_ATTENTION_MESSAGE], [], "Harbour Bank"),
        ([_ATTENTION_MESSAGE], [{"code": "gen.maintenance", "msg": "Some banks may be slow to update tonight."}], "Harbour Bank"),
        ([], [{"code": "gen.", "msg": _ATTENTION_MESSAGE}], "Harbour Bank"),
        ([], [{"code": "con.auth", "msg": _ATTENTION_MESSAGE}], "Harbour Bank"),
        ([_ATTENTION_MESSAGE], [], "Harbour Bank - Jim"),
    ],
    ids=["older-list-alone", "older-list-beside-errlist", "general-entry", "con-auth-without-an-id", "login-listed-with-its-holder"],
)
async def test_attention_message_needs_only_the_named_banks_sign_in(errors, errlist, harbour_name):
    """A message under no login's ID saying Harbour Bank may need attention asks for its sign-in, while Rewards Visa at another bank syncs"""
    answer = _two_bank_answer(errors=errors, errlist=errlist, harbour_name=harbour_name)

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.request_error is None
    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, _ATTENTION_MESSAGE)}
    assert {account.external_id for account in result.accounts} == {"ACT-chequing", "ACT-visa"}


async def test_bank_login_problem_under_an_unlisted_id_needs_the_sign_in_of_the_bank_its_message_names():
    """SimpleFIN Bridge sends con.auth with a conn_id no listed login has, so the message finds Harbour Bank, and Rewards Visa syncs"""
    message = "Connection to Harbour Bank may need attention. Auth required"
    answer = _two_bank_answer(errors=[], errlist=[{"code": "con.auth", "msg": message, "conn_id": "CON-unlisted"}])

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.request_error is None
    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, message)}
    assert result.warnings == ()


async def test_bank_login_problem_matching_no_listed_bank_is_also_a_warning():
    """A con.auth for a login and a bank the response doesn't list keeps bank accounts it leaves out from being read as gone"""
    problem = {"code": "con.auth", "msg": "Connection to Northgate Credit Union may need attention. Auth required", "conn_id": "CON-unlisted"}

    result = await _fetch(simplefin_adapter(RecordingBridge(_two_bank_answer(errors=[], errlist=[problem])).transport))

    error = _quoted(_BANK_LOGIN_NEEDED, problem["msg"])
    assert result.login_errors == {"CON-unlisted": error}
    assert result.warnings == (error,)


async def test_bank_login_problem_with_a_listed_id_stays_on_that_login_whatever_bank_its_message_names():
    """The conn_id decides where it matches a login, so a message naming Harbourline doesn't ask for Harbourline's sign-in"""
    problem = {"code": "con.auth", "msg": "Connection to Harbourline Card Services may need attention", "conn_id": "CON-harbour"}

    result = await _fetch(simplefin_adapter(RecordingBridge(_two_bank_answer(errors=[], errlist=[problem])).transport))

    assert set(result.login_errors) == {"CON-harbour"}


async def test_attention_message_prefers_the_bank_listed_by_exactly_its_name():
    """A message naming Harbourline Card Services leaves the login listed as "Harbourline Card Services - Jim" alone"""
    message = "Connection to Harbourline Card Services may need attention"
    answer = _two_bank_answer(errors=[message], errlist=[], harbour_name="Harbourline Card Services - Jim")

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.login_errors == {"CON-harbourline": _quoted(_BANK_LOGIN_NEEDED, message)}


async def test_attention_message_needs_every_login_listed_under_the_bank_in_any_letter_case():
    """Two logins at one bank can't be told apart by its name, so a message naming it asks for both sign-ins"""
    message = "Connection to HARBOURLINE card services may need attention"
    answer = _two_bank_answer(errors=[message], errlist=[], harbour_name="Harbourline Card Services")

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.login_errors == {login: _quoted(_BANK_LOGIN_NEEDED, message) for login in ("CON-harbour", "CON-harbourline")}


async def test_account_problem_worded_as_attention_stays_on_the_account_it_names():
    """An errlist entry for one bank account is read by its own ids, so its wording asks for no bank's sign-in"""
    problem = {"code": "act.failed", "msg": _ATTENTION_MESSAGE, "conn_id": "CON-harbour", "account_id": "ACT-chequing"}

    result = await _fetch(simplefin_adapter(RecordingBridge(_two_bank_answer(errors=[], errlist=[problem])).transport))

    assert result.login_errors == {}
    assert result.account_errors["ACT-chequing"] == _quoted(_UNKNOWN, _ATTENTION_MESSAGE)


async def test_attention_message_naming_no_listed_bank_beside_no_data_leaves_the_errlist_problem_standing():
    """With no account returned, a plain message matching no bank mustn't fail the whole request over the login errlist names"""
    answer = _json_answer(
        {
            "errors": ["Connection to Harbour may need attention"],
            "errlist": [{"code": "con.auth", "msg": "Sign in again.", "conn_id": "CON-harbour"}],
            "connections": [{"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"}],
            "accounts": [],
        }
    )

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.request_error is None
    assert result.login_errors == {"CON-harbour": _quoted(_BANK_LOGIN_NEEDED, "Sign in again.")}


async def test_general_authentication_error_worded_as_attention_still_needs_reconnecting():
    """gen.auth refuses the whole credential, so naming one bank in its message doesn't narrow it to that bank's sign-in"""
    answer = _two_bank_answer(errors=[], errlist=[{"code": "gen.auth", "msg": _ATTENTION_MESSAGE}])

    result = await _fetch(simplefin_adapter(RecordingBridge(answer).transport))

    assert result.request_error == _quoted(_CREDENTIAL_REJECTED, _ATTENTION_MESSAGE)


@pytest.mark.parametrize(
    "errlist", [[], [{"code": "con.auth", "msg": "Sign in again.", "conn_id": "CON-harbour"}]], ids=["alone", "beside-errlist"]
)
async def test_attention_message_naming_no_listed_bank_is_a_warning(errlist):
    """A plain message about a bank the response doesn't list matches no account, so it only keeps absent accounts from being read as gone"""
    message = "Connection to Harbour may need attention"

    result = await _fetch(simplefin_adapter(RecordingBridge(_two_bank_answer(errors=[message], errlist=errlist)).transport))

    assert set(result.login_errors) == {problem["conn_id"] for problem in errlist}
    assert result.warnings == (_quoted(_UNKNOWN, message),)


@pytest.mark.parametrize(
    ("message", "kind"),
    [("Too many requests today. Please make fewer requests.", _RATE_LIMITED), ("Harbour Bank needs you to sign in again.", _UNKNOWN)],
    ids=["quota", "sign-in"],
)
async def test_message_only_in_the_older_errors_list_without_data_fails_the_request(message, kind):
    """A plain message that comes back alone keeps nothing, and a quota one counts the day's requests as spent"""
    body = {"errors": [message], "connections": [], "accounts": []}

    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    assert result.request_error == _quoted(kind, message)
    assert result.warnings == ()


@pytest.mark.parametrize(
    ("msg", "refused"),
    [
        ("Requested date range exceeds recommended range of 45 days.", True),
        ("SimpleFIN Bridge is having trouble right now. Try again later.", False),
    ],
    ids=["naming-the-range", "maintenance"],
)
async def test_general_problem_with_no_data_refuses_the_accounts_only_when_it_names_the_date_range(msg, refused):
    """A range problem alone refuses every account asked for, and any other fails the request like an outage"""
    body = {"errlist": [{"code": "gen.api", "msg": msg}], "connections": [], "accounts": []}

    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    if refused:
        assert result.request_error is None
        assert result.account_errors == dict.fromkeys(_ALL_ACCOUNTS, _quoted(_UNKNOWN, msg))
    else:
        assert result.request_error == _quoted(_TEMPORARY, msg)
        assert result.account_errors == {}


async def test_account_left_out_of_the_response_fails(scenario: FakeBridgeScenario):
    """A requested account the response leaves out fails for this sync, while the others proceed"""
    await scenario.add_harbour_accounts()
    await scenario.change("PATCH", "/accounts/ACT-visa", {"hidden": True})

    result = await _fetch_from(scenario)

    assert result.request_error is None
    assert result.account_errors == {"ACT-visa": ProviderError(_UNKNOWN, "SimpleFIN Bridge didn't return this account")}
    assert [account.external_id for account in result.accounts] == ["ACT-chequing", "ACT-savings"]


@pytest.mark.parametrize(
    "body",
    [
        {"errlist": [{"code": "gen.auth", "msg": "x" * 100_000}], "connections": [], "accounts": []},
        {"errors": ["Too many requests. " + "x" * 100_000], "connections": [], "accounts": []},
    ],
    ids=["errlist", "older-errors-list"],
)
async def test_message_longer_than_the_reason_cap_is_cut_short_in_the_failure(body):
    """A bank's 100,000-character message is kept as a reason of 500 characters, with an ellipsis before its closing quotation mark."""
    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    assert result.request_error is not None
    assert len(result.request_error.reason) == 500
    assert result.request_error.reason.endswith('…"')


@pytest.mark.parametrize("secret", ["demo-user", "demo-password"])
@pytest.mark.parametrize(
    "problems",
    [
        {"errlist": [{"code": "gen.auth", "msg": "No access for {secret}"}]},
        {"errlist": [{"code": "con.auth", "msg": "Connection to Harbour Bank may need attention. No access for {secret}"}]},
        {"errors": ["No access for {secret}"]},
    ],
    ids=["errlist", "attention", "older-errors-list"],
)
async def test_message_repeating_part_of_the_access_url_shows_the_apps_own_words(problems, secret):
    """The Access URL's username and password each keep a message repeating them off the screen, wherever the message stands"""
    connections = [{"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"}]
    body = json.loads(json.dumps({**problems, "connections": connections, "accounts": []}).replace("{secret}", secret))

    result = await _fetch(simplefin_adapter(RecordingBridge(_json_answer(body)).transport))

    [error] = [result.request_error] if result.request_error is not None else result.login_errors.values()
    assert error.is_quoted is False
    assert "No access" not in error.reason
