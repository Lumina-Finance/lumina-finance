"""A sync follows the person's choice of when import rules apply

On manual an arriving item waits with only what the bank sent and is offered the rules. On skip review
a brand-new item the rules give a merchant and a category goes straight to the ledger, and any item the
ledger refuses, any past the most a press adds, and every item that waited before stay waiting. A link's
first import and a date range import add nothing, and a correction or removal of an accepted item opens
review as it does for everyone
"""

import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import select, text

from app.allowance_hook import AllowanceKind
from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition, OpenReviewKind
from app.models.tag import TransactionTag
from app.models.transaction import Transaction
from app.services.bank_sync import ingestion
from app.services.bank_sync.ingestion import store_booked_records
from app.services.bank_sync.providers.contract import ProviderRecord
from app.services.bank_sync.range_days import RangeImport
from tests.conftest import TestSession
from tests.routes.support import _create_second_user, _get_auth_header
from tests.routes.support.allowance_helpers import limit_stored_transactions
from tests.routes.support.bank_sync_helpers import (
    BANK_DATE,
    BANK_DESCRIPTION,
    _build_bank_transaction,
    _build_ledger_transaction,
    _changed_at,
    _commit_link,
    _commit_listed_connection,
    _commit_review_item,
    _dismiss_items,
    _new_account,
    _owner_session,
    _stored_item,
)
from tests.routes.support.group_helpers import share_with_partner, shared_changed_at
from tests.routes.support.import_rule_helpers import (
    _create_rule_ok,
    _description_contains,
    _make_category,
    _make_merchant,
    _make_tag,
)
from tests.routes.support.review_rule_helpers import _rules_inbox, _RulesInbox

_AT = datetime(2026, 10, 5, 9, 0, tzinfo=UTC)


def _record(
    external_id: str, description: str = BANK_DESCRIPTION, amount: int = -1250, day: date = BANK_DATE, removed: bool = False
) -> ProviderRecord:
    """Return a booked record the bank sends, the coffee on 3 October unless told otherwise"""
    return ProviderRecord(
        external_id=external_id,
        description=description,
        amount=amount,
        date=day,
        raw_amount=f"{amount / 100:.2f}",
        note=None,
        merchant=None,
        pending=False,
        removed=removed,
    )


async def _inbox(client, mode: str, *, importing: bool = False) -> _RulesInbox:
    """Sign up with Everyday linked to a bank account, the Coffee rule made and the import rules mode chosen

    The link has finished its import unless told otherwise, so a sync is a routine one
    """
    inbox = await _rules_inbox(client)
    await _commit_link(inbox.everyday_id, await _commit_listed_connection(inbox.user_id), importing=importing)
    await _create_rule_ok(
        client,
        inbox.headers,
        name="Coffee",
        conditions=[_description_contains("harbour")],
        merchant_id=inbox.merchant_id,
        category_id=inbox.category_id,
    )
    chosen = await client.patch("/me", json={"import_rules_mode": mode}, headers=inbox.headers)
    assert chosen.status_code == 200, chosen.text
    return inbox


async def _sync(
    inbox: _RulesInbox, records: list[ProviderRecord], budget: ingestion.AddBudget | None = None, *, running: RangeImport | None = None
) -> bool:
    """Store the records a bank sends for Everyday as a sync does, in the owner's session, and commit"""
    async with _owner_session(inbox.user_id) as syncing:
        link = await syncing.scalar(select(BankAccountLink).where(BankAccountLink.account_id == uuid.UUID(inbox.everyday_id)))
        changed = await store_booked_records(syncing, [(link, records)], observed_at=_AT, add_budget=budget, running=running)
        await syncing.commit()
    return changed


async def _balance(client, inbox: _RulesInbox) -> int:
    """Return Everyday's current balance as the accounts list reads it"""
    accounts = (await client.get("/accounts", headers=inbox.headers)).json()
    return next(account for account in accounts if account["id"] == inbox.everyday_id)["current_balance"]


async def _stored(description: str) -> BankTransaction:
    """Return the one stored bank transaction with this description"""
    async with TestSession() as session:
        return await session.scalar(select(BankTransaction).where(BankTransaction.description == description))


async def _ledger() -> list[Transaction]:
    """Return every ledger transaction"""
    async with TestSession() as session:
        return list(await session.scalars(select(Transaction)))


async def test_on_manual_an_arriving_item_waits_with_only_what_the_bank_sent_though_a_rule_matches_it(client):
    """The coffee is saved with no values and no digest, which reads as never put through the rules"""
    inbox = await _inbox(client, "manual")

    await _sync(inbox, [_record("TRN-1")])

    stored = await _stored(BANK_DESCRIPTION)
    assert (stored.rule_fill, stored.rules_version) == (None, None)
    assert stored.disposition == BankTransactionDisposition.AWAITING_REVIEW


async def test_on_skip_review_a_new_item_the_rules_complete_goes_to_the_ledger_and_the_rest_wait(client):
    """The coffee is added with its merchant and category, and the library fine, which no rule gives a merchant, waits"""
    inbox = await _inbox(client, "skip_review")

    changed = await _sync(inbox, [_record("TRN-1"), _record("TRN-2", "LIBRARY FINES")])

    coffee, library = await _stored(BANK_DESCRIPTION), await _stored("LIBRARY FINES")
    assert changed
    assert coffee.disposition == BankTransactionDisposition.ACCEPTED
    [added] = await _ledger()
    assert (coffee.transaction_id, str(added.merchant_id), str(added.category_id), added.amount) == (
        added.id,
        inbox.merchant_id,
        inbox.category_id,
        -1250,
    )
    assert library.disposition == BankTransactionDisposition.AWAITING_REVIEW


async def test_on_skip_review_a_sync_that_adds_to_a_shared_account_refreshes_it_for_the_partner(client):
    """The coffee reaches Everyday's ledger with nobody pressing anything, and the marker the partner's app checks moves"""
    inbox = await _inbox(client, "skip_review")
    partner_headers = await share_with_partner(client, inbox.headers, inbox.everyday_id)
    before = await shared_changed_at(client, partner_headers)

    await _sync(inbox, [_record("TRN-1")])

    assert len(await _ledger()) == 1
    assert await shared_changed_at(client, partner_headers) != before


@pytest.mark.parametrize("either_direction", [True, False])
async def test_on_skip_review_a_refund_goes_to_the_ledger_as_money_in_only_while_either_direction_is_on(client, either_direction):
    """The +50.00 refund is added under the expense category without turning around, or waits with the balance untouched"""
    inbox = await _inbox(client, "skip_review")
    await client.patch("/me", json={"import_rules_either_direction": either_direction}, headers=inbox.headers)

    await _sync(inbox, [_record("TRN-1", "HARBOUR REFUND", amount=5000)])

    added = [(transaction.amount, str(transaction.category_id)) for transaction in await _ledger()]
    assert added == ([(5000, inbox.category_id)] if either_direction else [])
    assert await _balance(client, inbox) == (5000 if either_direction else 0)


async def test_on_skip_review_a_batch_that_fits_is_asked_once_and_added(client):
    """Two items against room for two are one ask of two, not an ask for each, and both reach the ledger"""
    inbox = await _inbox(client, "skip_review")
    asked = limit_stored_transactions(2)

    await _sync(inbox, [_record("TRN-1"), _record("TRN-2")])

    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]
    assert len(await _ledger()) == 2


async def test_on_skip_review_a_batch_the_allowance_check_refuses_leaves_every_item_waiting(client):
    """The store is called directly with a check refusing every batch, so neither item reaches the ledger and both wait for review"""
    inbox = await _inbox(client, "skip_review")
    limit_stored_transactions(1)

    await _sync(inbox, [_record("TRN-1"), _record("TRN-2")])

    assert await _ledger() == []
    async with TestSession() as session:
        dispositions = list(await session.scalars(select(BankTransaction.disposition)))
    assert dispositions == [BankTransactionDisposition.AWAITING_REVIEW] * 2


async def test_on_automatic_the_same_item_fills_and_waits(client):
    """Only a person who skips review has an item added as it arrives"""
    inbox = await _inbox(client, "automatic")

    await _sync(inbox, [_record("TRN-1")])

    stored = await _stored(BANK_DESCRIPTION)
    assert stored.disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert stored.rule_fill["merchant"]["id"] == inbox.merchant_id
    assert stored.rule_fill["category"]["id"] == inbox.category_id
    assert await _ledger() == []


async def test_on_skip_review_an_item_that_waited_before_is_filled_but_not_added(client):
    """Only a brand-new item is added: this one was waiting and its bank values changed, so it waits with the rules' values"""
    inbox = await _inbox(client, "skip_review")
    waiting = await _commit_review_item(inbox.everyday_id, "TRN-1", description="LIBRARY FINES")

    await _sync(inbox, [_record("TRN-1")])

    stored = await _stored_item(waiting)
    assert stored.disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert stored.rule_fill["merchant"]["id"] == inbox.merchant_id
    assert await _ledger() == []


async def test_on_skip_review_an_item_whose_add_fails_in_the_database_after_the_ledger_row_is_written_waits(client, monkeypatch):
    """The first add dies inside Postgres once its row is in the ledger, so the savepoint takes the row back and the next item is added"""
    inbox = await _inbox(client, "skip_review")
    add = ingestion.write_new_item
    refused: list[uuid.UUID] = []

    async def fail_after_the_write(db, user, record, *args, **kwargs):
        written = await add(db, user, record, *args, **kwargs)
        if not refused:
            refused.append(record.id)
            await db.execute(text("SELECT 1 / 0"))
        return written

    monkeypatch.setattr(ingestion, "write_new_item", fail_after_the_write)

    await _sync(inbox, [_record("TRN-1"), _record("TRN-2")])

    async with TestSession() as session:
        stored = {row.id: row for row in await session.scalars(select(BankTransaction))}
    assert stored[refused[0]].disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert stored[refused[0]].transaction_id is None
    [added] = await _ledger()
    [other] = [row for row in stored.values() if row.id != refused[0]]
    assert (other.disposition, other.transaction_id) == (BankTransactionDisposition.ACCEPTED, added.id)
    assert await _balance(client, inbox) == -1250


async def test_on_skip_review_no_more_than_a_press_adds_are_added_in_one_sync(client, monkeypatch):
    """With the most a press adds at one, the second coffee waits for review"""
    inbox = await _inbox(client, "skip_review")
    monkeypatch.setattr(ingestion, "MAX_ADDED_PER_PRESS", 1)

    await _sync(inbox, [_record("TRN-1"), _record("TRN-2")])

    assert len(await _ledger()) == 1
    async with TestSession() as session:
        waiting = list(
            await session.scalars(select(BankTransaction).where(BankTransaction.disposition == BankTransactionDisposition.AWAITING_REVIEW))
        )
    assert len(waiting) == 1


async def test_on_skip_review_the_cap_is_shared_by_every_part_of_one_job(client):
    """Two parts of a job sharing a budget of two add two coffees between them, and the third waits"""
    inbox = await _inbox(client, "skip_review")
    budget = ingestion.AddBudget(remaining=2)

    await _sync(inbox, [_record("TRN-1")], budget)
    await _sync(inbox, [_record("TRN-2"), _record("TRN-3")], budget)

    assert len(await _ledger()) == 2
    assert budget.remaining == 0


async def test_on_skip_review_each_account_has_its_balances_rebuilt_once_from_its_earliest_added_item_and_the_cache_is_marked(
    client, monkeypatch
):
    """Three coffees on three days are one rebuild from the earliest day, the balance holds all three and the owner's data time moves"""
    inbox = await _inbox(client, "skip_review")
    rebuild = ingestion.recompute_account_snapshots
    calls: list[dict] = []

    async def counting(db, earliest):
        calls.append(dict(earliest))
        return await rebuild(db, earliest)

    monkeypatch.setattr(ingestion, "recompute_account_snapshots", counting)
    before = await _changed_at(client, inbox.headers)
    days = [date(2026, 10, 3), date(2026, 10, 1), date(2026, 10, 2)]

    await _sync(inbox, [_record(f"TRN-{number}", day=day) for number, day in enumerate(days)])

    assert len(await _ledger()) == 3
    assert calls == [{uuid.UUID(inbox.everyday_id): date(2026, 10, 1)}]
    assert await _balance(client, inbox) == -3750
    assert await _changed_at(client, inbox.headers) > before


async def test_on_skip_review_the_tags_a_rule_gives_reach_the_added_transaction(client):
    """A rule giving a tag along with the merchant and category adds the coffee with it"""
    inbox = await _inbox(client, "skip_review")
    tag_id = await _make_tag(client, inbox.headers, "Treat")
    await _create_rule_ok(client, inbox.headers, name="Treat", conditions=[_description_contains("harbour")], tag_ids=[tag_id])

    await _sync(inbox, [_record("TRN-1")])

    [added] = await _ledger()
    async with TestSession() as session:
        tags = list(await session.scalars(select(TransactionTag.tag_id).where(TransactionTag.transaction_id == added.id)))
    assert [str(tag) for tag in tags] == [tag_id]


async def test_on_skip_review_a_links_first_import_leaves_every_item_waiting(client):
    """While the link's import runs the person sees what the new history brought, though the rules complete the coffee"""
    inbox = await _inbox(client, "skip_review", importing=True)

    await _sync(inbox, [_record("TRN-1")])

    assert (await _stored(BANK_DESCRIPTION)).disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert await _ledger() == []


async def test_on_skip_review_a_date_range_import_leaves_every_item_waiting(client):
    """A range's window brings items in for review even on a link whose own import is over"""
    inbox = await _inbox(client, "skip_review")
    window = RangeImport(date(2026, 10, 1), date(2026, 10, 31), date(2026, 10, 1), restores_dismissed=False)

    await _sync(inbox, [_record("TRN-1")], running=window)

    assert (await _stored(BANK_DESCRIPTION)).disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert await _ledger() == []


async def test_on_skip_review_a_scheduled_sync_of_a_link_whose_import_is_over_adds_the_item(client):
    """The other side of the two above: the same coffee on a routine sync is added"""
    inbox = await _inbox(client, "skip_review")

    await _sync(inbox, [_record("TRN-1")])

    assert (await _stored(BANK_DESCRIPTION)).disposition == BankTransactionDisposition.ACCEPTED
    assert len(await _ledger()) == 1


async def test_on_skip_review_a_correction_and_a_removal_of_accepted_items_still_open_review(client):
    """Skipping review applies to new items, so what the bank changes in the ledger is still the person's to decide"""
    inbox = await _inbox(client, "skip_review")
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(inbox.everyday_id))
        ledger = [_build_ledger_transaction(account, uuid.UUID(inbox.category_id)) for _ in range(2)]
        session.add_all(ledger)
        await session.flush()
        session.add_all(
            _build_bank_transaction(account, f"TRN-accepted-{number}", transaction=transaction) for number, transaction in enumerate(ledger)
        )
        await session.commit()

    await _sync(inbox, [_record("TRN-accepted-0", amount=-9999), _record("TRN-accepted-1", removed=True)])

    async with TestSession() as session:
        opened = {row.open_kind for row in await session.scalars(select(BankTransaction))}
    assert opened == {OpenReviewKind.CORRECTION, OpenReviewKind.REMOVAL}
    assert len(await _ledger()) == 2


@pytest.mark.parametrize(("items", "added"), [(3, 3), (4, 3)])
async def test_on_skip_review_exactly_a_press_adds_are_all_added_and_one_more_waits(client, monkeypatch, items, added):
    """With the most a press adds at three, three coffees are all added and a fourth waits"""
    inbox = await _inbox(client, "skip_review")
    monkeypatch.setattr(ingestion, "MAX_ADDED_PER_PRESS", 3)

    await _sync(inbox, [_record(f"TRN-{number}") for number in range(items)])

    assert len(await _ledger()) == added
    async with TestSession() as session:
        waiting = await session.scalar(
            select(text("count(*)"))
            .select_from(BankTransaction)
            .where(BankTransaction.disposition == BankTransactionDisposition.AWAITING_REVIEW)
        )
    assert waiting == items - added


async def test_on_skip_review_a_budget_of_nothing_adds_nothing(client):
    """A job whose earlier parts used the cap leaves every later item waiting"""
    inbox = await _inbox(client, "skip_review")

    changed = await _sync(inbox, [_record("TRN-1")], ingestion.AddBudget(remaining=0))

    assert changed
    assert await _ledger() == []
    assert (await _stored(BANK_DESCRIPTION)).disposition == BankTransactionDisposition.AWAITING_REVIEW


async def test_two_owners_in_one_call_have_only_the_one_who_skips_review_added(client):
    """Both owners have the same rule and a coffee it fills completely, but only the one who skips review has it added"""
    inbox = await _inbox(client, "skip_review")
    second = await _create_second_user(client)
    headers = _get_auth_header(second)
    other_id = uuid.UUID(second.json()["user"]["id"])
    account_id = await _new_account(client, headers, "Everyday")
    await _create_rule_ok(
        client,
        headers,
        name="Coffee",
        conditions=[_description_contains("harbour")],
        merchant_id=await _make_merchant(client, headers, "Harbour Coffee"),
        category_id=await _make_category(client, headers, "Coffee"),
    )
    await _commit_link(account_id, await _commit_listed_connection(other_id))
    async with TestSession() as session:
        links = list(await session.scalars(select(BankAccountLink)))
        # The table owner's session reaches both owners' rows, and only a named person may mark an account changed
        await session.execute(text("SELECT set_config('app.current_user_id', :user_id, true)"), {"user_id": str(inbox.user_id)})
        await store_booked_records(session, [(link, [_record("TRN-1")]) for link in links], observed_at=_AT)
        await session.commit()

    async with TestSession() as session:
        stored = {row.owner_id: row for row in await session.scalars(select(BankTransaction))}
    assert stored[inbox.user_id].disposition == BankTransactionDisposition.ACCEPTED
    assert stored[other_id].disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert "category" in stored[other_id].rule_fill, "the second owner's item was filled completely and still waits"
    assert len(await _ledger()) == 1


async def test_on_skip_review_a_dismissed_item_a_routine_sync_sends_again_stays_dismissed(client):
    """The person's dismissal stands whatever the bank sends"""
    inbox = await _inbox(client, "skip_review")
    dismissed = await _commit_review_item(inbox.everyday_id, "TRN-1")
    async with TestSession() as session:
        await _dismiss_items(session, [dismissed])
        await session.commit()

    await _sync(inbox, [_record("TRN-1")])

    assert (await _stored_item(dismissed)).disposition == BankTransactionDisposition.DISMISSED
    assert await _ledger() == []


async def test_on_skip_review_a_dismissed_item_a_range_brings_back_waits_and_is_not_added(client):
    """A range asked to restore dismissed items puts the item back in review, and nothing adds it"""
    inbox = await _inbox(client, "skip_review")
    dismissed = await _commit_review_item(inbox.everyday_id, "TRN-1")
    async with TestSession() as session:
        await _dismiss_items(session, [dismissed])
        await session.commit()
    window = RangeImport(date(2026, 10, 1), date(2026, 10, 31), date(2026, 10, 1), restores_dismissed=True)

    await _sync(inbox, [_record("TRN-1")], running=window)

    assert (await _stored_item(dismissed)).disposition == BankTransactionDisposition.AWAITING_REVIEW
    assert await _ledger() == []
