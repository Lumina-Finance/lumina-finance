"""Matching the balances of every account linked through one connection in a single save

The list holds each linked account whose balance differs from its bank's once what is waiting for
review is counted, worked out exactly as the account's own balance match offer. An account the offer can't
be worked out for yet is listed with the reason, so one long import or one unreadable amount holds back
that account alone. An account already matching is left out.

A bank may send what a credit card owes as a positive balance, which reads as the bank owing the user, and
matching it that way would be wrong by twice the debt. So a card whose bank balance is positive is
listed as unanswered until the user says which it is, and the save records the answer on the link.

The save records every match or none. Each names the offer the user was shown, and one that has moved
refuses the whole save
"""

import uuid
from collections.abc import Sequence

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.bank_connection import BankAccountLink, BankLinkState
from app.models.base import AccountType
from app.models.user import User
from app.schemas.bank_sync import ConnectionBalanceMatchResponse, RecordConnectionBalanceMatchesRequest
from app.services.accounts.access import check_own_personal_accounts
from app.services.accounts.balance_adjustments import add_balance_adjustment
from app.services.accounts.snapshots import sort_by_snapshot_lock
from app.services.allowance.currency import find_read_only_reason, require_writable_record
from app.services.bank_sync.availability import LINK_NOT_OWN_DETAIL, read_provider_labels
from app.services.bank_sync.balance_comparison import (
    compare_bank_balances,
    match_adjustment_date,
    offer_balance_match,
    read_balance_day,
    sum_waiting_changes,
)
from app.services.bank_sync.balance_match import match_note
from app.services.bank_sync.balance_sign import ONLY_A_CARD_DETAIL
from app.services.bank_sync.connections import get_own_connection
from app.services.bank_sync.review_pause import lock_account_links
from app.services.cache_state import mark_accounts_changed


async def list_connection_balance_matches(db: AsyncSession, user: User, connection_id: uuid.UUID) -> list[ConnectionBalanceMatchResponse]:
    """Return the connection's linked accounts whose balances differ or can't be compared yet, by account name

    Args:
        db: Active database session
        user: The connection's owner
        connection_id: The connection the accounts are linked through

    Returns:
        Each account with its balances and the adjustment offered, or why none is

    Raises:
        HTTPException 404: The connection isn't the user's
        HTTPException 422: The profile's timezone no longer resolves
    """
    connection = await get_own_connection(db, user.id, connection_id)
    linked = await db.execute(
        select(BankAccountLink, Account)
        .join(Account, Account.id == BankAccountLink.account_id)
        .where(BankAccountLink.connection_id == connection.id, BankAccountLink.state == BankLinkState.ACTIVE)
        .order_by(Account.name, Account.id)
    )
    return await _describe_matches(db, [(link, account) for link, account in linked], user)


async def record_connection_balance_matches(
    db: AsyncSession, user: User, connection_id: uuid.UUID, request: RecordConnectionBalanceMatchesRequest
) -> list[ConnectionBalanceMatchResponse]:
    """Record the balance matches the user confirmed, and what they said of each card's balance, in one save

    Args:
        db: Active database session
        user: The connection's owner
        connection_id: The connection the accounts are linked through
        request: Each account with the offer the user was shown

    Returns:
        What is left to match, as list_connection_balance_matches returns it

    Raises:
        HTTPException 403: An account isn't the user's own personal account, or is read-only
        HTTPException 404: The connection or an account isn't the user's, or an account isn't linked through it
        HTTPException 409: An offer is no longer the one the user was shown
        HTTPException 422: A card's positive balance has no answer, an account that isn't a card has
            one, or the profile's timezone no longer resolves
    """
    connection = await get_own_connection(db, user.id, connection_id)
    provider = connection.provider
    chosen = {match.account_id: match for match in request.matches}
    await check_own_personal_accounts(db, list(chosen), user.id, not_own_detail=LINK_NOT_OWN_DETAIL)

    # The links are locked after their connections, then the accounts shared, the order recording one
    # account's match takes them in, so a sync or a review decision can't move an offer meanwhile
    links = {
        link.account_id: link
        for link in await lock_account_links(db, list(chosen))
        if link.state == BankLinkState.ACTIVE and link.connection_id == connection_id
    }
    accounts = await db.scalars(
        select(Account).where(Account.id.in_(links)).order_by(Account.id).with_for_update(read=True).execution_options(populate_existing=True)
    )
    linked = [(links[account.id], account) for account in accounts]
    if len(linked) < len(chosen):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="One of these accounts is no longer linked through this connection")

    signs_changed = set()
    for link, account in linked:
        await require_writable_record(db, user, account)
        owed_as_positive = chosen[account.id].bank_reports_owed_as_positive
        if owed_as_positive is None:
            continue
        if account.account_type != AccountType.CREDIT_CARD:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=ONLY_A_CARD_DETAIL)
        if link.bank_reports_owed_as_positive != owed_as_positive:
            link.bank_reports_owed_as_positive = owed_as_positive
            signs_changed.add(account.id)

    rows = {row.account_id: row for row in await _describe_matches(db, linked, user)}
    adjusted: dict[uuid.UUID, tuple[BankAccountLink, Account, int]] = {}
    for link, account in linked:
        match = chosen[account.id]
        row = rows.get(account.id)
        if row is not None and row.owed_sign_unanswered and match.bank_reports_owed_as_positive is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Please say whether {account.name}'s balance is owed or a credit"
            )

        # A card's answer alone can close the difference, so there may be nothing to adjust
        amount = 0 if row is None else row.amount
        if amount != match.offered_amount or (amount == 0 and account.id not in signs_changed):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"The difference for {account.name} has changed. Please check the new amounts and try again",
            )
        if amount:
            adjusted[account.id] = (link, account, amount)

    note = match_note((await read_provider_labels(db, [provider]))[provider])
    for account_id in sort_by_snapshot_lock(adjusted):
        link, account, amount = adjusted[account_id]
        await add_balance_adjustment(db, account, user=user, amount=amount, adjustment_date=match_adjustment_date(link), note=note)
    await mark_accounts_changed(db, [account.id for _, account in linked])
    await db.commit()
    return await list_connection_balance_matches(db, user, connection_id)


async def _describe_matches(
    db: AsyncSession, linked: Sequence[tuple[BankAccountLink, Account]], user: User
) -> list[ConnectionBalanceMatchResponse]:
    """Return each active link's balances with the match offered or why none is, leaving out the accounts that match

    It runs a fixed number of queries for each day the bank balances are as of, however many links there are
    """
    tz = user.tz
    balances = await compare_bank_balances(db, [link for link, _ in linked], tz=tz)
    waiting = await sum_waiting_changes(
        db, {link.account_id: read_balance_day(balances[link.id].balance_date, tz=tz) for link, _ in linked if link.id in balances}
    )
    rows = []
    for link, account in linked:
        balance = balances.get(link.id)
        waiting_amount = waiting.get(account.id)
        offer = None
        if link.importing:
            blocked_reason = "importing"
        elif balance is None or balance.amount is None:
            blocked_reason = "no_bank_balance"
        elif waiting_amount is None:
            blocked_reason = "unreadable_amount"
        else:
            blocked_reason = None
            offer = offer_balance_match(link, balance, waiting_amount)
            if offer is None:
                continue
            if await find_read_only_reason(db, user, account) is not None:
                blocked_reason = "read_only"
                offer = None
        rows.append(
            ConnectionBalanceMatchResponse(
                account_id=account.id,
                bank_balance=balance.amount if balance else None,
                balance_date=balance.balance_date if balance else None,
                ledger_balance=balance.ledger_balance if balance else None,
                waiting_amount=waiting_amount,
                amount=offer.amount if offer else None,
                adjustment_date=match_adjustment_date(link),
                blocked_reason=blocked_reason,
                owed_sign_unanswered=blocked_reason is None
                and account.account_type == AccountType.CREDIT_CARD
                and not link.bank_reports_owed_as_positive
                and balance.amount > 0,
            )
        )
    return rows
