"""The daily and 30-day caps on how often one account asks to change its email address, through the request route

The day a refusal names, and both ends of each window, are tested on the service in
tests/services/auth/test_email_change_pause.py
"""

import asyncio
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select

from app.models.auth import EmailChangeRequestRecord
from app.services.auth import email_change
from tests.conftest import TestSession
from tests.routes.support import (
    SIGNUP_PAYLOAD,
    _create_user,
    _get_auth_header,
    _get_step_up_lockout,
    _seed_currency,
    sign_up_confirmed,
)
from tests.routes.support.lock_helpers import _cancel_unfinished, _pid, _wait_until_waiting_on
from tests.routes.support.mailbox import mailbox
from tests.routes.support.signup_check_helpers import install_signup_check, refuse_every_address

_CHANGE = "/auth/email/change"
_CONFIRM = "/auth/email/change/confirm"
_PASSWORD = SIGNUP_PAYLOAD["password"]
_WRONG_PASSWORD = "WrongPassword123!"

# 09:00 in Toronto, the time zone every account here signs up with. Years ahead, so each link a frozen
# request stores is still live when the test confirms it on the real clock
_NINE_AM = datetime(2030, 11, 28, 14, 0, tzinfo=UTC)

_CAPPED_UNTIL_NOV_29 = {"detail": "You can change your email address again on Nov 29, 2030"}


async def _request_change(client, auth, new_email: str, *, password: str = _PASSWORD):
    """Ask for the new address, stepping up with the account's password"""
    return await client.post(_CHANGE, headers=auth, json={"new_email": new_email, "step_up": {"password": password}})


async def _signed_up(client, email: str) -> dict:
    """Sign up a confirmed account with the address and return its auth header, once the test has seeded the currency"""
    return _get_auth_header(await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": email}))


async def _records() -> int:
    """Return how many requests are recorded against any account"""
    async with TestSession() as session:
        return await session.scalar(select(func.count()).select_from(EmailChangeRequestRecord))


async def _fill_the_day(client, auth, freeze_now) -> None:
    """Make the account's three requests of the day at 09:00, 09:30 and 10:00, each accepted"""
    for minutes in (0, 30, 60):
        freeze_now(email_change, _NINE_AM + timedelta(minutes=minutes))
        assert (await _request_change(client, auth, f"at{minutes}@example.com")).status_code == 204


async def test_request_past_the_daily_cap_refused_before_the_step_up_and_sends_nothing(client, freeze_now):
    """Three requests in a morning are each emailed, and a fourth that afternoon is refused, spending no password attempt"""
    auth = _get_auth_header(await _create_user(client))
    await _fill_the_day(client, auth, freeze_now)
    assert [len(mailbox.sent_to(f"at{minutes}@example.com")) for minutes in (0, 30, 60)] == [1, 1, 1]
    mailbox.sent.clear()
    freeze_now(email_change, _NINE_AM + timedelta(hours=6))

    refused = await _request_change(client, auth, "fourth@example.com", password=_WRONG_PASSWORD)

    assert refused.status_code == 429
    assert refused.json() == _CAPPED_UNTIL_NOV_29
    assert mailbox.sent == []
    assert await _get_step_up_lockout(auth) is None, "the wrong password was never checked"
    assert (await client.get("/me", headers=auth)).status_code == 200, "the session stays signed in"
    assert await _records() == 3, "the refused request is not recorded"


async def test_request_a_day_after_the_oldest_one_works_and_refused_requests_never_count(client, freeze_now):
    """The 09:00 request stops counting a day later, and a request refused at noon never counted, so 09:01 the next day works"""
    auth = _get_auth_header(await _create_user(client))
    await _fill_the_day(client, auth, freeze_now)
    freeze_now(email_change, _NINE_AM + timedelta(hours=3))
    assert (await _request_change(client, auth, "noon@example.com")).status_code == 429

    freeze_now(email_change, _NINE_AM + timedelta(days=1, minutes=1))
    reopened = await _request_change(client, auth, "next.day@example.com")

    assert reopened.status_code == 204
    assert len(mailbox.sent_to("next.day@example.com")) == 1


async def test_request_at_the_cap_for_the_accounts_own_address_says_it_is_unchanged(client, freeze_now):
    """The account's own address is refused as unchanged first, even once the account is at its cap"""
    auth = _get_auth_header(await _create_user(client))
    await _fill_the_day(client, auth, freeze_now)

    own = await _request_change(client, auth, SIGNUP_PAYLOAD["email"])

    assert own.status_code == 422
    assert own.json()["detail"] == "This is already your email address. Please enter a different one"


async def test_request_the_sign_up_check_refuses_counts_like_any_other(client, freeze_now, monkeypatch):
    """Three requests the check refuses send nothing and fill the cap, so a fourth for a free address is refused"""
    auth = _get_auth_header(await _create_user(client))
    install_signup_check(monkeypatch, refuse_every_address)
    await _fill_the_day(client, auth, freeze_now)
    assert mailbox.sent == []

    refused = await _request_change(client, auth, "fourth@example.com")

    assert refused.status_code == 429


async def test_request_for_an_address_another_account_holds_counts_and_is_refused_alike(client, freeze_now):
    """Three requests for a taken address send nothing and fill the cap, and the fourth answers as one for a free address does"""
    freeze_now(email_change, _NINE_AM)
    await _seed_currency()
    await _signed_up(client, "taken@example.com")
    asking_taken = await _signed_up(client, "asks.taken@example.com")
    asking_free = await _signed_up(client, "asks.free@example.com")
    for index in range(3):
        assert (await _request_change(client, asking_taken, "taken@example.com")).status_code == 204
        assert (await _request_change(client, asking_free, f"free{index}@example.com")).status_code == 204
    assert mailbox.sent_to("taken@example.com") == [], "an address another account holds is sent nothing"

    taken = await _request_change(client, asking_taken, "taken@example.com")
    free = await _request_change(client, asking_free, "free3@example.com")

    assert taken.status_code == 429
    assert (taken.status_code, taken.json()) == (free.status_code, free.json())
    assert set(taken.headers) == set(free.headers)


async def test_account_at_its_cap_leaves_other_accounts_and_its_own_link_working(client, freeze_now):
    """One account's count holds back only its own requests, and its latest link still confirms"""
    freeze_now(email_change, _NINE_AM)
    await _seed_currency()
    capped = await _signed_up(client, "capped@example.com")
    other = await _signed_up(client, "other@example.com")
    for index in range(3):
        assert (await _request_change(client, capped, f"capped{index}@example.com")).status_code == 204
    assert (await _request_change(client, capped, "capped3@example.com")).status_code == 429

    others_request = await _request_change(client, other, "others.new@example.com")
    confirmed = await client.post(_CONFIRM, json={"token": mailbox.confirmation_token("capped2@example.com")})

    assert others_request.status_code == 204
    assert len(mailbox.sent_to("others.new@example.com")) == 1
    assert confirmed.status_code == 200
    assert confirmed.json() == {"email": "capped2@example.com"}


async def test_request_under_a_daily_setting_of_one_refuses_the_second(client, freeze_now, monkeypatch):
    """An instance allowing one request a day refuses the second, and the first's link still works"""
    monkeypatch.setattr(email_change, "EMAIL_CHANGE_DAILY_LIMIT", 1)
    freeze_now(email_change, _NINE_AM)
    auth = _get_auth_header(await _create_user(client))
    assert (await _request_change(client, auth, "first@example.com")).status_code == 204

    second = await _request_change(client, auth, "second@example.com")

    assert second.status_code == 429
    assert mailbox.sent_to("second@example.com") == []
    confirmed = await client.post(_CONFIRM, json={"token": mailbox.confirmation_token("first@example.com")})
    assert confirmed.json() == {"email": "first@example.com"}


class _HeldRequest:
    """The first request to reach the address lookup, paused there with the account's request lock held until released"""

    def __init__(self, monkeypatch):
        self.held, self.release, self.pid = asyncio.Event(), asyncio.Event(), None
        find_holder = email_change.find_user_id_by_email

        async def pause_first(db, email):
            if self.pid is None:
                self.pid = await _pid(db)
                self.held.set()
                await self.release.wait()
            return await find_holder(db, email)

        monkeypatch.setattr(email_change, "find_user_id_by_email", pause_first)


async def test_two_requests_at_once_for_the_last_place_accept_only_one(client, freeze_now, monkeypatch):
    """Two requests that both pass the early check queue on the account, so the second finds the cap full"""
    freeze_now(email_change, _NINE_AM)
    auth = _get_auth_header(await _create_user(client))
    for index in range(2):
        assert (await _request_change(client, auth, f"earlier{index}@example.com")).status_code == 204
    hold = _HeldRequest(monkeypatch)
    first = asyncio.create_task(_request_change(client, auth, "first.racer@example.com"))
    requests = [first]
    try:
        async with asyncio.timeout(10):
            await hold.held.wait()
            second = asyncio.create_task(_request_change(client, auth, "second.racer@example.com"))
            requests.append(second)
            await _wait_until_waiting_on(hold.pid, second)
            hold.release.set()
            answers = (await first).status_code, (await second).status_code
    finally:
        hold.release.set()
        await _cancel_unfinished(requests)

    assert answers == (204, 429)
    assert await _records() == 3
    assert mailbox.sent_to("second.racer@example.com") == []


async def test_confirm_while_a_new_request_is_under_way_changes_the_address_and_refuses_the_request(client, freeze_now, monkeypatch):
    """Opening the pending link never waits on a newer request, and that request is refused since the change ended its session"""
    freeze_now(email_change, _NINE_AM)
    auth = _get_auth_header(await _create_user(client))
    assert (await _request_change(client, auth, "pending@example.com")).status_code == 204
    hold = _HeldRequest(monkeypatch)
    asking = asyncio.create_task(_request_change(client, auth, "newer@example.com"))
    try:
        # A confirmation queued behind the held request would never answer, so the bound fails the test
        async with asyncio.timeout(10):
            await hold.held.wait()
            confirmed = await client.post(_CONFIRM, json={"token": mailbox.confirmation_token("pending@example.com")})
            hold.release.set()
            asked = await asking
    finally:
        hold.release.set()
        await _cancel_unfinished([asking])

    assert confirmed.status_code == 200
    assert confirmed.json() == {"email": "pending@example.com"}
    assert asked.status_code == 401
    assert asked.json()["detail"] == "Reauthentication required"
    assert mailbox.sent_to("newer@example.com") == []
