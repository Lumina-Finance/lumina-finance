"""What the user has to do for each account's sync to resume: the emails that tell them, and the account's sync status

An account left out shows a sync that silently stopped, and one shown needing a bank sign-in while
its connection needs reconnecting sends the user to the wrong fix first. One no longer linked that
still asks for a bank sign-in nags about an account that isn't syncing. An email that doesn't say what stopped and what to do leaves
the user guessing, and one carrying the credential or transactions leaks them. A failed send that
stops the ones after it leaves those users untold, and one logged by its recipient leaks their address
"""

import logging
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from sqlalchemy import select, update

from app.models.bank_connection import BankAccountLink, BankConnection, BankLinkState
from app.services.bank_sync.action_needed import (
    ActionNeededKind,
    choose_account_emails,
    flag_rejected_credential,
    flag_signin_needed,
    read_actions_needed,
    send_action_emails,
)
from app.services.bank_sync.providers.contract import ProviderError, ProviderErrorKind
from app.services.bank_sync.providers.reported import reported_error
from app.services.email import RenderedEmail
from app.services.email import contract as email_contract
from app.services.service_name import set_service_name
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _build_account, _build_bank_link, _build_external_account
from tests.routes.support.identity_helpers import _act_as

_REJECTED_AT = datetime(2026, 10, 2, 9, tzinfo=UTC)
_SIGNIN_SINCE = datetime(2026, 10, 3, 9, tzinfo=UTC)
_UNLINKED_AT = datetime(2026, 9, 30, tzinfo=UTC)

# A bank sign-in problem the provider sent no message with, in the adapter's own sentence
_NO_MESSAGE = ProviderError(ProviderErrorKind.BANK_LOGIN_NEEDED, "Fake Bank says your bank needs you to sign in again")


async def _commit_links(connection: BankConnection, **links: dict) -> dict:
    """Commit an account of the connection's owner for each name, linked to a bank account on the connection with the link's fields set as given

    Returns:
        Each account's id, by name
    """
    accounts = {name: _build_account(connection.owner_id, name=name) for name in links}
    async with TestSession() as session:
        session.add_all(accounts.values())
        await session.flush()
        session.add_all(_build_bank_link(accounts[name], connection, f"ACT-{name}", **values) for name, values in links.items())
        await session.commit()
    return {name: account.id for name, account in accounts.items()}


async def _reject(connection: BankConnection) -> None:
    """Commit the connection's credential as rejected at _REJECTED_AT"""
    async with TestSession() as session:
        await session.execute(update(BankConnection).where(BankConnection.id == connection.id).values(credential_rejected_at=_REJECTED_AT))
        await session.commit()


async def _read_as_owner(connection: BankConnection, account_ids) -> dict:
    """Return what the accounts need, read as the connection's owner under row-level security"""
    async with _act_as(connection.owner_id) as session:
        return await read_actions_needed(session, account_ids)


async def test_read_actions_needed_shows_reconnect_needed_for_every_account_still_linked_through_a_rejected_connection(connections):
    """Everyday waits on a bank sign-in too, and Card waits for its bank account to be chosen. Both need a reconnect

    Reconnecting comes before the bank sign-in, and Old, unlinked, needs nothing
    """
    connection = connections[0]
    ids = await _commit_links(
        connection,
        everyday={"signin_needed_since": _SIGNIN_SINCE},
        card={"state": BankLinkState.CHOOSE_ACCOUNT},
        old={"state": BankLinkState.UNLINKED, "unlinked_at": _UNLINKED_AT},
    )
    await _reject(connection)

    assert await _read_as_owner(connection, ids.values()) == {
        ids["everyday"]: ActionNeededKind.RECONNECT,
        ids["card"]: ActionNeededKind.RECONNECT,
    }


async def test_read_actions_needed_shows_bank_sign_in_needed_only_for_a_linked_account_waiting_on_one(connections):
    """On a working connection, Everyday waits on a bank sign-in, and nothing else needs one

    Savings syncs, and Old was unlinked, still carrying a sign-in mark from before
    """
    connection = connections[0]
    ids = await _commit_links(
        connection,
        everyday={"signin_needed_since": _SIGNIN_SINCE},
        savings={},
        old={"state": BankLinkState.UNLINKED, "unlinked_at": _UNLINKED_AT, "signin_needed_since": _SIGNIN_SINCE},
    )

    assert await _read_as_owner(connection, ids.values()) == {ids["everyday"]: ActionNeededKind.BANK_LOGIN}


async def test_action_emails_say_what_stopped_syncing_and_how_to_resume_it(connections, environment_naming_another_service):
    """Each action-needed email as its owner reads it, naming what stopped syncing and what to do, and nothing of the credential or transactions

    Reconnect needed names the connection by the nickname its owner gave it and lists the accounts
    linked through it, or says what to do before linking any. Bank sign-in needed names the bank and
    the site to sign in on, and Choose bank account names the account and the bank account it followed
    """
    family, unlinked = connections[0], connections[1]
    ids = await _commit_links(family, Everyday={}, Card={})
    async with TestSession() as session:
        await session.execute(update(BankConnection).where(BankConnection.id == family.id).values(nickname="Family banks"))
        for name in ("Everyday", "Card"):
            listed = _build_external_account(family, f"ACT-{name}")
            listed.login_key, listed.institution_name = "CON-chase", "Chase"
            session.add(listed)
        await session.commit()

    async with _act_as(family.owner_id) as session:
        connection = await session.get_one(BankConnection, family.id)
        links = (await session.scalars(select(BankAccountLink).where(BankAccountLink.connection_id == family.id))).all()
        everyday = [link for link in links if link.account_id == ids["Everyday"]]
        emails = [
            *await flag_rejected_credential(session, connection, at=_REJECTED_AT),
            *await flag_signin_needed(session, connection, links, {link.id: _NO_MESSAGE for link in links}, at=_SIGNIN_SINCE),
            *await choose_account_emails(session, connection, everyday),
        ]
    async with _act_as(unlinked.owner_id) as session:
        emails += await flag_rejected_credential(session, await session.get_one(BankConnection, unlinked.id), at=_REJECTED_AT)

    assert [(email.recipient, email.message.subject, email.message.text_body) for email in emails] == [
        (
            "owner0@example.com",
            "Reconnect Fake Bank to resume syncing",
            "Fake Bank rejected your Family banks connection, so syncing has stopped for:\n\n"
            "- Card\n"
            "- Everyday\n\n"
            "Please reconnect in Settings to resume syncing.",
        ),
        (
            "owner0@example.com",
            "Sign in to your bank again in Fake Bank Online",
            "Please sign in to Chase again in Fake Bank Online. Syncing has stopped for:\n\n"
            "- Card\n"
            "- Everyday\n\n"
            "Lumina Finance checks each day and resumes syncing after you sign in again.",
        ),
        (
            "owner0@example.com",
            "Choose a bank account again to resume syncing",
            "Fake Bank now lists Everyday Chequing differently. Please choose Everyday's bank account again to resume syncing.\n\n"
            "If Fake Bank lists the bank account as before again, Everyday resumes syncing by itself.",
        ),
        (
            "owner1@example.com",
            "Reconnect Fake Bank to resume syncing",
            "Fake Bank rejected your connection.\n\nPlease reconnect in Settings before linking accounts.",
        ),
    ]


async def test_the_bank_sign_in_email_names_the_service_code_set(connections):
    """The email's closing says which service resumes syncing, so a service that code named is not shown as another"""
    family = connections[0]
    await _commit_links(family, Everyday={})
    async with TestSession() as session:
        listed = _build_external_account(family, "ACT-Everyday")
        listed.login_key, listed.institution_name = "CON-chase", "Chase"
        session.add(listed)
        await session.commit()
    set_service_name("Example Service")

    async with _act_as(family.owner_id) as session:
        connection = await session.get_one(BankConnection, family.id)
        links = (await session.scalars(select(BankAccountLink).where(BankAccountLink.connection_id == family.id))).all()
        emails = await flag_signin_needed(session, connection, links, {link.id: _NO_MESSAGE for link in links}, at=_SIGNIN_SINCE)

    assert emails[0].message.text_body.endswith("Example Service checks each day and resumes syncing after you sign in again.")
    assert "Lumina Finance" not in emails[0].message.text_body


@pytest.mark.parametrize(
    ("message", "lead"),
    [
        pytest.param(
            "Connection to Chase may need attention",
            'Reported by Fake Bank: "Connection to Chase may need attention". Syncing has stopped at Chase for:',
            id="no-end-punctuation",
        ),
        pytest.param(
            "Sign in again.",
            'Reported by Fake Bank: "Sign in again." Syncing has stopped at Chase for:',
            id="ends-with-a-full-stop",
        ),
        pytest.param(
            "Did you change banks?",
            'Reported by Fake Bank: "Did you change banks?" Syncing has stopped at Chase for:',
            id="ends-with-a-question-mark",
        ),
        pytest.param(
            "Sign in again!",
            'Reported by Fake Bank: "Sign in again!" Syncing has stopped at Chase for:',
            id="ends-with-an-exclamation-mark",
        ),
    ],
)
async def test_the_bank_sign_in_email_opens_with_the_message_the_provider_sent(connections, message, lead):
    """The provider's message opens the email, whose own words name the bank and don't say to sign in, as the message may do neither"""
    said = reported_error(ProviderErrorKind.BANK_LOGIN_NEEDED, "Fake Bank", message, otherwise=_NO_MESSAGE.reason)
    family = connections[0]
    await _commit_links(family, Everyday={})
    async with TestSession() as session:
        listed = _build_external_account(family, "ACT-Everyday")
        listed.login_key, listed.institution_name = "CON-chase", "Chase"
        session.add(listed)
        await session.commit()

    async with _act_as(family.owner_id) as session:
        connection = await session.get_one(BankConnection, family.id)
        links = (await session.scalars(select(BankAccountLink).where(BankAccountLink.connection_id == family.id))).all()
        [email] = await flag_signin_needed(session, connection, links, {link.id: said for link in links}, at=_SIGNIN_SINCE)

    assert email.message.subject == "Your bank connection needs attention in Fake Bank Online"
    assert email.message.text_body.startswith(lead)
    assert "Everyday" in email.message.text_body
    assert email.message.text_body.endswith("Lumina Finance checks each day and resumes syncing once the connection works again.")


async def test_send_action_emails_logs_a_send_that_fails_by_its_connection_and_still_sends_the_next(connections, monkeypatch, caplog):
    """The mail server refuses the first owner's Reconnect needed email, and the second owner's still goes out

    The warning names the state and the first connection's id, and neither the recipient nor any account
    """
    first, second = connections[0], connections[1]
    await _commit_links(first, Everyday={})
    emails = []
    for connection in (first, second):
        async with _act_as(connection.owner_id) as session:
            emails += await flag_rejected_credential(session, await session.get_one(BankConnection, connection.id), at=_REJECTED_AT)
    sent = []

    async def refuse_the_first_owners(recipient: str, message: RenderedEmail) -> None:
        """Refuse the first owner's email, as a mail server that is down does, and accept the rest"""
        if recipient == "owner0@example.com":
            raise ConnectionRefusedError(f"The mail server refused {recipient}")
        sent.append(recipient)

    monkeypatch.setattr(email_contract, "_active_sender", SimpleNamespace(send=refuse_the_first_owners))
    with caplog.at_level(logging.WARNING, logger=send_action_emails.__module__):
        await send_action_emails(emails)

    assert sent == ["owner1@example.com"]
    assert [record.getMessage() for record in caplog.records if record.name == send_action_emails.__module__] == [
        f"Couldn't send the action-needed email for Reconnect needed on connection {first.id}: ConnectionRefusedError"
    ]

    # A mail server's error often repeats the recipient, so the log keeps the error's type alone
    assert "owner0@example.com" not in caplog.text


async def test_read_actions_needed_reads_nothing_of_another_users_accounts(connections):
    """The first owner's accounts need a reconnect, but the second owner asks about them and learns nothing"""
    connection = connections[0]
    ids = await _commit_links(connection, everyday={})
    await _reject(connection)

    assert await _read_as_owner(connections[1], ids.values()) == {}
