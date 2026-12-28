"""Source address on the abuse log lines for sign-in, sign-up and reset requests"""

import json
import re
import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.abuse_log import SOURCE_ADDRESS_ALWAYS_ROUTES, SOURCE_ADDRESS_ON_FAILURE_ROUTES
from app.main import app
from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _seed_currency, _seed_reset_token

_CLIENT_ADDRESS = "203.0.113.9"
_FORGED_ADDRESS = "198.51.100.7"
_WRONG_PASSWORD = "wrong-password-1"

# The failregex the public docs print for fail2ban, so a change to these lines that breaks it fails here
_DOCS_FAILREGEX = (
    r'^\{"log":"\{\\"time\\":\\"[^"\\]*\\",\\"method\\":\\"[^"\\]*\\",\\"route\\":\\"/auth/[^"\\]*\\",'
    r'\\"status\\":\d+,\\"ip\\":\\"<ADDR>\\"\}\\n","stream":"stdout"'
)
# fail2ban replaces this tag with its own address pattern, which this test stands in for
_FILTER_ADDRESS_TAG = "<ADDR>"
_ADDRESS_PATTERN = r"(?P<address>[0-9a-fA-F:.]+)"


def _filter_regex() -> re.Pattern:
    """Return the docs' fail2ban failregex, with the address tag filled in"""
    return re.compile(_DOCS_FAILREGEX.replace(_FILTER_ADDRESS_TAG, _ADDRESS_PATTERN))


def _as_docker_log_line(line: str, stream: str = "stdout") -> str:
    """Return the line as Docker's JSON log file stores it"""
    return json.dumps({"log": line + "\n", "stream": stream, "time": "2026-10-27T04:11:10.512345678Z"}, separators=(",", ":"))


def _client_from(address: str) -> AsyncClient:
    """Return a test client whose requests arrive from the given address"""
    transport = ASGITransport(app=app, client=(address, 51000))
    return AsyncClient(transport=transport, base_url="http://test")


async def test_failed_sign_ins_log_the_address_in_one_form(abuse_log_lines):
    """Three failed sign-ins from one address write three lines the filter reads that address from, with no email"""
    async with _client_from(_CLIENT_ADDRESS) as client:
        for _ in range(3):
            response = await client.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": _WRONG_PASSWORD})
            assert response.status_code == 401

    assert len(abuse_log_lines) == 3
    for line in abuse_log_lines:
        assert json.loads(line)["ip"] == _CLIENT_ADDRESS
        assert json.loads(line)["route"] == "/auth/login"
        assert SIGNUP_PAYLOAD["email"] not in line
        assert _WRONG_PASSWORD not in line
        assert _filter_regex().search(_as_docker_log_line(line)).group("address") == _CLIENT_ADDRESS


async def test_the_filter_matches_only_a_whole_line_the_app_wrote_for_a_request(abuse_log_lines):
    """Text a user typed that copies such a line reaches the log inside another line, or on the stream errors go to"""
    async with _client_from(_CLIENT_ADDRESS) as client:
        await client.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": _WRONG_PASSWORD})
    [genuine] = abuse_log_lines

    assert _filter_regex().search(_as_docker_log_line(genuine))
    assert _filter_regex().search(_as_docker_log_line(genuine, stream="stderr")) is None
    assert _filter_regex().search(_as_docker_log_line(f"Account {genuine}")) is None
    assert _filter_regex().search(_as_docker_log_line(f"{genuine} was renamed")) is None


async def test_a_successful_sign_in_logs_nothing(client, abuse_log_lines):
    """A correct sign-in is not counted toward a ban, so it writes no line"""
    await _create_user(client)
    abuse_log_lines.clear()

    async with _client_from(_CLIENT_ADDRESS) as from_address:
        response = await from_address.post("/auth/login", json={"email": SIGNUP_PAYLOAD["email"], "password": SIGNUP_PAYLOAD["password"]})

    assert response.status_code == 200
    assert abuse_log_lines == []


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        ("/auth/signup", {key: value for key, value in SIGNUP_PAYLOAD.items() if key != "password"}),
        ("/auth/password/forgot", {"email": SIGNUP_PAYLOAD["email"]}),
    ],
)
async def test_sign_up_and_reset_requests_log_the_address_whatever_the_outcome(abuse_log_lines, path, payload):
    """Each sign-up and reset request counts toward a ban, even one that succeeds"""
    await _seed_currency()
    async with _client_from(_CLIENT_ADDRESS) as client:
        response = await client.post(path, json=payload)

    assert response.status_code == 204
    assert len(abuse_log_lines) == 1
    assert json.loads(abuse_log_lines[0])["ip"] == _CLIENT_ADDRESS
    assert SIGNUP_PAYLOAD["email"] not in abuse_log_lines[0]


async def test_a_refused_reset_link_check_logs_the_address_and_a_good_one_logs_nothing(client, abuse_log_lines):
    """Guessing at reset links counts toward a ban, while checking a working link does not, and no line holds the token"""
    signup = await _create_user(client)
    raw_token = await _seed_reset_token(uuid.UUID(signup.json()["user"]["id"]))
    abuse_log_lines.clear()

    async with _client_from(_CLIENT_ADDRESS) as from_address:
        good = await from_address.post("/auth/password/reset/check", json={"token": raw_token})
        assert good.status_code == 200
        assert abuse_log_lines == []

        refused = await from_address.post("/auth/password/reset/check", json={"token": "guessed-reset-token"})

    assert refused.status_code == 400
    assert len(abuse_log_lines) == 1
    assert json.loads(abuse_log_lines[0])["route"] == "/auth/password/reset/check"
    assert json.loads(abuse_log_lines[0])["ip"] == _CLIENT_ADDRESS
    assert "guessed-reset-token" not in abuse_log_lines[0]


async def test_other_routes_log_nothing(abuse_log_lines):
    """A request to any other route writes no abuse line"""
    async with _client_from(_CLIENT_ADDRESS) as client:
        await client.get("/health")
        await client.get("/no-such-path")

    assert abuse_log_lines == []


async def test_a_forged_forwarding_header_does_not_change_the_logged_address(abuse_log_lines):
    """The address is the connection's own: a client cannot name a different one with a header"""
    async with _client_from(_CLIENT_ADDRESS) as client:
        await client.post(
            "/auth/login",
            json={"email": SIGNUP_PAYLOAD["email"], "password": _WRONG_PASSWORD},
            headers={"X-Forwarded-For": _FORGED_ADDRESS, "Forwarded": f"for={_FORGED_ADDRESS}", "X-Real-IP": _FORGED_ADDRESS},
        )

    assert json.loads(abuse_log_lines[0])["ip"] == _CLIENT_ADDRESS
    assert _FORGED_ADDRESS not in abuse_log_lines[0]


@pytest.mark.parametrize("route", sorted(SOURCE_ADDRESS_ALWAYS_ROUTES | SOURCE_ADDRESS_ON_FAILURE_ROUTES))
async def test_every_listed_route_logs_the_address_whatever_router_it_sits_in(abuse_log_lines, route):
    """A request from one address to each listed route, nested or not, writes one line the filter reads, so a ban sees them all"""
    async with _client_from(_CLIENT_ADDRESS) as client:
        response = await client.post(route, json={})

    assert 400 <= response.status_code < 500
    assert len(abuse_log_lines) == 1
    assert json.loads(abuse_log_lines[0])["route"] == route
    assert _filter_regex().search(_as_docker_log_line(abuse_log_lines[0])).group("address") == _CLIENT_ADDRESS
