"""A new bank item no import rule matches is filled from how the person filed similar accepted bank transactions before

Merchant, category and tags are each filled only where the closest past transactions agree, and
nothing is filled until the person has filed enough of them. A rule's own values come first, and on
skip review an item filled this way with a merchant and a category goes to the ledger as a rule's would.
The matcher's cases are tested in
`tests/services/bank_sync/test_auto_match.py`, and here the path through a sync, the saved values and the list
"""

import uuid
from dataclasses import replace
from datetime import UTC, datetime

from sqlalchemy import select, update

from app.models.account import Account
from app.models.bank_connection import BankAccountLink
from app.models.bank_transaction import BankTransaction, BankTransactionDisposition
from app.models.transaction import Transaction
from app.services.bank_sync import arrival_fills, rule_apply
from app.services.bank_sync.ingestion import store_booked_records
from app.services.bank_sync.providers.contract import ProviderRecord
from tests.conftest import TestSession
from tests.routes.support import _create_second_user, _get_auth_header
from tests.routes.support.auto_match_helpers import FiledRow, commit_filed_rows
from tests.routes.support.bank_sync_helpers import (
    BANK_DATE,
    _build_waiting_file_row,
    _commit_link,
    _commit_listed_connection,
    _commit_review_item,
    _new_account,
    _new_group_account,
    _owner_session,
    _review_page,
)
from tests.routes.support.import_rule_helpers import (
    _create_rule_ok,
    _description_contains,
    _make_category,
    _make_merchant,
    _make_tag,
    _system_category_id,
)
from tests.routes.support.review_rule_helpers import _rules_inbox, _RulesInbox

_AT = datetime(2026, 10, 5, 9, 0, tzinfo=UTC)

# Rows with a merchant the matcher needs before it fills anything
_ENOUGH = 50


def _record(external_id: str, description: str, amount: int = -575) -> ProviderRecord:
    """Return a booked record the bank sends, dated on the bank's usual test day"""
    return ProviderRecord(
        external_id=external_id,
        description=description,
        amount=amount,
        date=BANK_DATE,
        raw_amount=f"{amount / 100:.2f}",
        note=None,
        merchant=None,
        pending=False,
    )


async def _filed_inbox(client, mode: str = "automatic") -> tuple[_RulesInbox, dict[str, str]]:
    """Sign up with Everyday linked to a bank account, the import rules mode chosen, and the records the filed transactions use

    Returns:
        The inbox, and the ids of the merchants, categories and tag made, by name. Coffee is the inbox's own category.
        Amazon's default category is Shopping
    """
    inbox = await _rules_inbox(client)
    await _commit_link(inbox.everyday_id, await _commit_listed_connection(inbox.user_id), importing=False)
    chosen = await client.patch("/me", json={"import_rules_mode": mode}, headers=inbox.headers)
    assert chosen.status_code == 200, chosen.text
    ids = {"Coffee": inbox.category_id}
    for name in ("Dining", "Groceries", "Shopping"):
        ids[name] = await _system_category_id(client, inbox.headers, name)
    for name in ("Household", "Books"):
        ids[name] = await _make_category(client, inbox.headers, name)
    for name in ("Blue Bottle", "Corner Market", "Walmart"):
        ids[name] = await _make_merchant(client, inbox.headers, name)
    ids["Amazon"] = await _make_merchant(client, inbox.headers, "Amazon", default_category_id=ids["Shopping"])
    ids["Treats"] = await _make_tag(client, inbox.headers, "Treats")
    return inbox, ids


def _market_rows(ids: dict[str, str], count: int) -> list[FiledRow]:
    """Return filed transactions at a corner market, a place nothing else in these tests resembles"""
    return [FiledRow(f"CORNER MARKET {number}", ids["Corner Market"], ids["Groceries"]) for number in range(count)]


def _blue_bottle_rows(ids: dict[str, str], count: int, category: str = "Coffee") -> list[FiledRow]:
    """Return coffees filed as Blue Bottle with the Treats tag, each with its own store number"""
    return [
        FiledRow(f"SQ *BLUE BOTTLE {4400 + number}", ids["Blue Bottle"], ids[category], (ids["Treats"],), amount=-550)
        for number in range(count)
    ]


async def _sync(inbox: _RulesInbox, records: list[ProviderRecord]) -> None:
    """Store the records a bank sends for Everyday as a sync does, in the owner's session, and commit"""
    async with _owner_session(inbox.user_id) as syncing:
        link = await syncing.scalar(select(BankAccountLink).where(BankAccountLink.account_id == uuid.UUID(inbox.everyday_id)))
        await store_booked_records(syncing, [(link, records)], observed_at=_AT)
        await syncing.commit()


async def _stored(description: str) -> BankTransaction:
    """Return the one stored bank transaction with this description, waiting or not"""
    async with TestSession() as session:
        return await session.scalar(
            select(BankTransaction).where(BankTransaction.description == description, BankTransaction.transaction_id.is_(None))
        )


def _auto(record_id: str) -> dict:
    """Return a value as an item saves it when matched from past transactions: its id and no rule"""
    return {"id": record_id, "auto_match": True}


async def test_a_new_item_is_filled_from_similar_past_transactions_and_one_nothing_resembles_is_not(client):
    """The Blue Bottle coffee gets its merchant, category and tag saved and listed as matched, and the new cafe nothing"""
    inbox, ids = await _filed_inbox(client)
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 74), *_blue_bottle_rows(ids, 6)])

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411"), _record("TRN-2", "SQ *NEWCAFE")])

    coffee, cafe = await _stored("SQ *BLUE BOTTLE 4411"), await _stored("SQ *NEWCAFE")
    assert coffee.disposition == BankTransactionDisposition.AWAITING_REVIEW, "a filled item still waits for review"
    assert coffee.rule_fill == {
        "merchant": _auto(ids["Blue Bottle"]),
        "category": _auto(ids["Coffee"]),
        "tags": [_auto(ids["Treats"])],
    }, "merchant, category and tag come from the six coffees filed alike"
    assert cafe.rule_fill is None, "nothing filed resembles the new cafe, so no merchant is guessed"
    page = await _review_page(client, inbox.headers)
    assert page["rules"]["auto_match_progress"] is None, "enough are filed, so there is no progress to show"
    listed = {item["id"]: item for item in page["items"]}
    fill = listed[str(coffee.id)]["rule_fill"]
    assert fill["merchant"] == {"id": ids["Blue Bottle"], "name": "Blue Bottle", "rule": None, "auto_matched": True}
    assert (fill["category"]["name"], fill["category"]["rule"], fill["category"]["auto_matched"]) == ("Coffee", None, True)
    assert [(tag["name"], tag["auto_matched"]) for tag in fill["tags"]] == [("Treats", True)]
    assert listed[str(cafe.id)]["rule_fill"] is None


async def test_an_item_a_rule_matches_gets_only_the_rules_values_and_nothing_from_the_past(client):
    """The rule gives Blue Bottle and no category, and the Coffee the coffees were filed under is not filled in"""
    inbox, ids = await _filed_inbox(client)
    rule = await _create_rule_ok(
        client, inbox.headers, name="Coffee shops", conditions=[_description_contains("blue bottle")], merchant_id=ids["Blue Bottle"]
    )
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 74), *_blue_bottle_rows(ids, 6)])

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill == {
        "merchant": {"id": ids["Blue Bottle"], "rule": {"id": rule["id"], "name": "Coffee shops"}}
    }


async def test_on_manual_nothing_is_filled_from_the_past(client):
    """The person applies their rules themselves, so the coffee waits with only what the bank sent, and the list shows no progress"""
    inbox, ids = await _filed_inbox(client, "manual")
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 10), *_blue_bottle_rows(ids, 2)])

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    stored = await _stored("SQ *BLUE BOTTLE 4411")
    assert (stored.rule_fill, stored.rules_version) == (None, None)
    assert (await _review_page(client, inbox.headers))["rules"]["auto_match_progress"] is None


async def test_before_enough_are_filed_nothing_is_filled_and_the_list_counts_the_ones_filed_so_far(client):
    """Twelve coffees and market trips filed fill nothing, and the three filed as a transfer are not counted"""
    inbox, ids = await _filed_inbox(client)
    ids["Move"] = await _make_category(client, inbox.headers, "Move", kind="transfer")
    filed = [*_market_rows(ids, 6), *_blue_bottle_rows(ids, 6), *_blue_bottle_rows(ids, 3, category="Move")]
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, filed)

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None
    assert (await _review_page(client, inbox.headers))["rules"]["auto_match_progress"] == {"filed": 12, "needed": _ENOUGH}


async def test_a_merchant_split_between_categories_gets_its_default_category_or_none(client):
    """Amazon's closest rows split Household and Books, so it gets its default Shopping, and Walmart with no default gets only itself"""
    inbox, ids = await _filed_inbox(client)
    split = [
        FiledRow(f"{text} {number}", ids[merchant], ids[category], amount=-4000)
        for merchant, text in (("Amazon", "AMAZON.CA*AB"), ("Walmart", "WALMART SUPERCENTER"))
        for number, category in enumerate(("Household", "Books", "Household", "Books", "Household", "Books"))
    ]
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 38), *split])

    await _sync(inbox, [_record("TRN-1", "AMAZON.CA*AB12", -4000), _record("TRN-2", "WALMART SUPERCENTER 7", -4000)])

    assert (await _stored("AMAZON.CA*AB12")).rule_fill == {"merchant": _auto(ids["Amazon"]), "category": _auto(ids["Shopping"])}
    assert (await _stored("WALMART SUPERCENTER 7")).rule_fill == {"merchant": _auto(ids["Walmart"])}


async def test_on_skip_review_items_filled_from_the_past_or_by_a_rule_go_to_the_ledger_and_one_missing_a_category_waits(client):
    """In one sync, the coffee matched from the past and the bakery a rule fills are added, and Walmart, matched with no category, waits"""
    inbox, ids = await _filed_inbox(client, "skip_review")
    ids["Bakery"] = await _make_merchant(client, inbox.headers, "Bakery")
    await _create_rule_ok(
        client,
        inbox.headers,
        name="Bakery",
        conditions=[_description_contains("bakery")],
        merchant_id=ids["Bakery"],
        category_id=ids["Dining"],
    )
    split = [
        FiledRow(f"WALMART SUPERCENTER {number}", ids["Walmart"], ids[category], amount=-4000)
        for number, category in enumerate(("Household", "Books", "Household", "Books", "Household", "Books"))
    ]
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 68), *_blue_bottle_rows(ids, 6), *split])
    arriving = {"SQ *BLUE BOTTLE 4411": -575, "ACME BAKERY": -575, "WALMART SUPERCENTER 7": -4000}
    async with TestSession() as session:
        before = await session.scalar(select(BankTransaction).where(BankTransaction.description.in_(arriving)))
    assert before is None, "none of the three has arrived before the sync"

    await _sync(inbox, [_record(f"TRN-{number}", text, amount) for number, (text, amount) in enumerate(arriving.items())])

    async with TestSession() as session:
        stored = {
            row.description: row for row in await session.scalars(select(BankTransaction).where(BankTransaction.description.in_(arriving)))
        }
        ledger = {
            row.id: (str(row.merchant_id), str(row.category_id))
            for row in await session.scalars(select(Transaction).where(Transaction.id.in_([row.transaction_id for row in stored.values()])))
        }
    added = {description: ledger.get(row.transaction_id) for description, row in stored.items()}
    coffee, bakery, walmart = stored["SQ *BLUE BOTTLE 4411"], stored["ACME BAKERY"], stored["WALMART SUPERCENTER 7"]
    assert coffee.disposition == BankTransactionDisposition.ACCEPTED, "a complete match from the past skips review"
    assert added["SQ *BLUE BOTTLE 4411"] == (ids["Blue Bottle"], ids["Coffee"]), "the coffee is added with the matched values"
    assert bakery.disposition == BankTransactionDisposition.ACCEPTED, "a complete fill by a rule skips review"
    assert added["ACME BAKERY"] == (ids["Bakery"], ids["Dining"]), "the bakery is added with the rule's values"
    assert walmart.disposition == BankTransactionDisposition.AWAITING_REVIEW, "a match with no category waits"
    assert walmart.rule_fill == {"merchant": _auto(ids["Walmart"])}, "Walmart keeps its matched merchant while it waits"


async def test_another_persons_filed_transactions_never_teach_a_person_who_has_enough_of_their_own(client):
    """Someone else filed six Blue Bottle coffees, and this person with their own 50 market trips gets nothing for theirs"""
    inbox, ids = await _filed_inbox(client)
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, _market_rows(ids, _ENOUGH))
    second = await _create_second_user(client)
    other_headers = _get_auth_header(second)
    other_account = await _new_account(client, other_headers, "Everyday")
    other_ids = {
        "Blue Bottle": await _make_merchant(client, other_headers, "Blue Bottle"),
        "Coffee": await _make_category(client, other_headers, "Coffee"),
        "Treats": await _make_tag(client, other_headers, "Treats"),
    }
    await commit_filed_rows(uuid.UUID(second.json()["user"]["id"]), other_account, _blue_bottle_rows(other_ids, _ENOUGH))

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None


async def test_a_past_transaction_whose_category_was_corrected_in_the_ledger_teaches_the_corrected_category(client):
    """Three coffees were filed as Dining and then corrected to Coffee, so the new coffee gets Coffee"""
    inbox, ids = await _filed_inbox(client)
    filed = await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 47), *_blue_bottle_rows(ids, 3, category="Dining")])
    for transaction_id in filed[-3:]:
        corrected = await client.patch(f"/transactions/{transaction_id}", json={"category_id": ids["Coffee"]}, headers=inbox.headers)
        assert corrected.status_code == 200, corrected.text

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill["category"] == _auto(ids["Coffee"])


async def test_past_transactions_filed_as_transfers_teach_nothing(client):
    """Six coffees were filed under a transfer category. Rules never set one and nor does this, so the new coffee gets nothing"""
    inbox, ids = await _filed_inbox(client)
    ids["Move"] = await _make_category(client, inbox.headers, "Move", kind="transfer")
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, _ENOUGH), *_blue_bottle_rows(ids, 6, category="Move")])

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None


async def test_pressing_apply_rules_fills_a_waiting_bank_item_the_same_way_but_not_on_manual_or_a_matched_or_file_item(client):
    """The plain coffee gets its matched values once the person stops applying rules themselves, and the rule's item and file row none"""
    inbox, ids = await _filed_inbox(client, "manual")
    rule = await _create_rule_ok(
        client, inbox.headers, name="Downtown", conditions=[_description_contains("downtown")], merchant_id=ids["Blue Bottle"]
    )
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, 74), *_blue_bottle_rows(ids, 6)])
    await _commit_review_item(inbox.everyday_id, "TRN-1", description="SQ *BLUE BOTTLE 4411")
    await _commit_review_item(inbox.everyday_id, "TRN-2", description="SQ *BLUE BOTTLE DOWNTOWN")
    async with TestSession() as session:
        account = await session.get_one(Account, uuid.UUID(inbox.everyday_id))
        session.add(_build_waiting_file_row(account, description="SQ *BLUE BOTTLE 4412"))
        await session.commit()
    ruled = {"merchant": {"id": ids["Blue Bottle"], "rule": {"id": rule["id"], "name": "Downtown"}}}

    on_manual = await client.post("/bank-review/items/apply-rules", headers=inbox.headers)

    assert on_manual.json() == {"changed_count": 1}, "only the downtown coffee, which the rule gives"
    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None, "nothing is matched from the past on manual"
    chosen = await client.patch("/me", json={"import_rules_mode": "automatic"}, headers=inbox.headers)
    assert chosen.status_code == 200, chosen.text

    on_automatic = await client.post("/bank-review/items/apply-rules", headers=inbox.headers)

    assert on_automatic.json() == {"changed_count": 1}, "only the plain coffee changes"
    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill == {
        "merchant": _auto(ids["Blue Bottle"]),
        "category": _auto(ids["Coffee"]),
        "tags": [_auto(ids["Treats"])],
    }
    assert (await _stored("SQ *BLUE BOTTLE DOWNTOWN")).rule_fill == ruled, "a rule's item gets nothing from the past, not even a category"
    assert (await _stored("SQ *BLUE BOTTLE 4412")).rule_fill is None, "a file row is left to the rules"


async def _unreadable_history(*_args):
    """Stand in for reading the past transactions, which fails"""
    raise RuntimeError("the past transactions can't be read")


async def test_a_failure_reading_the_past_transactions_keeps_the_values_the_rules_gave_on_arrival(client, monkeypatch):
    """The downtown rule fills one coffee and the new cafe goes to the history, which fails, so the coffee keeps its rule values"""
    inbox, ids = await _filed_inbox(client)
    rule = await _create_rule_ok(
        client, inbox.headers, name="Downtown", conditions=[_description_contains("downtown")], merchant_id=ids["Blue Bottle"]
    )
    monkeypatch.setattr(arrival_fills, "load_history", _unreadable_history)

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE DOWNTOWN"), _record("TRN-2", "SQ *NEWCAFE")])

    ruled, cafe = await _stored("SQ *BLUE BOTTLE DOWNTOWN"), await _stored("SQ *NEWCAFE")
    assert ruled.rule_fill == {"merchant": {"id": ids["Blue Bottle"], "rule": {"id": rule["id"], "name": "Downtown"}}}
    assert cafe.rule_fill is None
    assert cafe.rules_version == ruled.rules_version is not None, "both were put through the rules"


async def test_a_failure_reading_the_past_transactions_keeps_the_values_the_rules_give_when_pressing_apply_rules(client, monkeypatch):
    """The press saves the downtown rule's merchant on the waiting coffee though the history can't be read"""
    inbox, ids = await _filed_inbox(client)
    rule = await _create_rule_ok(
        client, inbox.headers, name="Downtown", conditions=[_description_contains("downtown")], merchant_id=ids["Blue Bottle"]
    )
    await _commit_review_item(inbox.everyday_id, "TRN-1", description="SQ *BLUE BOTTLE DOWNTOWN")
    monkeypatch.setattr(rule_apply, "load_history", _unreadable_history)

    pressed = await client.post("/bank-review/items/apply-rules", headers=inbox.headers)

    assert pressed.json() == {"changed_count": 1}
    assert (await _stored("SQ *BLUE BOTTLE DOWNTOWN")).rule_fill == {
        "merchant": {"id": ids["Blue Bottle"], "rule": {"id": rule["id"], "name": "Downtown"}}
    }


async def test_a_transaction_on_a_group_account_the_user_reaches_teaches_nothing_and_counts_for_nothing(client):
    """Six Blue Bottle coffees on the family's joint account would be the 50th to 55th filed, but only the 49 on Everyday count"""
    inbox, ids = await _filed_inbox(client)
    joint = await _new_group_account(client, inbox.headers)
    joint_rows = [replace(row, account_id=joint) for row in _blue_bottle_rows(ids, 6)]
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, _ENOUGH - 1), *joint_rows])

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None, "the group account's rows didn't open the history or teach"
    assert (await _review_page(client, inbox.headers))["rules"]["auto_match_progress"] == {"filed": _ENOUGH - 1, "needed": _ENOUGH}


async def test_progress_counts_only_rows_with_a_merchant_and_goes_away_with_the_fiftieth_on_any_page_but_the_first(client):
    """On skip review, 49 filed and three with no merchant show 49 on the first page and nothing on the next, and one more filed ends it"""
    inbox, ids = await _filed_inbox(client, "skip_review")
    no_merchant = [FiledRow(f"OLD SHOP {number}", None, ids["Groceries"]) for number in range(3)]
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, [*_market_rows(ids, _ENOUGH - 1), *no_merchant])
    await _commit_review_item(inbox.everyday_id, "TRN-1", description="FIRST WAITING")
    await _commit_review_item(inbox.everyday_id, "TRN-2", description="SECOND WAITING")

    first = await _review_page(client, inbox.headers, limit=1)
    second = await _review_page(client, inbox.headers, limit=1, cursor=first["next_cursor"])

    assert first["rules"]["auto_match_progress"] == {"filed": _ENOUGH - 1, "needed": _ENOUGH}
    assert second["rules"] is None
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, _market_rows(ids, 1))
    assert (await _review_page(client, inbox.headers))["rules"]["auto_match_progress"] is None


async def _mark_split(ledger_ids: list[uuid.UUID], *, is_split: bool = True) -> None:
    """Mark the ledger transactions as split, as a split leaves the transaction its parts are listed under, or as not split"""
    async with TestSession() as session:
        await session.execute(update(Transaction).where(Transaction.id.in_(ledger_ids)).values(is_split=is_split))
        await session.commit()


async def test_a_split_transaction_teaches_nothing(client):
    """Six coffees were filed and then split, so the new coffee gets nothing from them, and the same six unsplit teach it everything"""
    inbox, ids = await _filed_inbox(client)
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, _market_rows(ids, _ENOUGH))
    coffees = await commit_filed_rows(inbox.user_id, inbox.everyday_id, _blue_bottle_rows(ids, 6))
    await _mark_split(coffees)

    await _sync(inbox, [_record("TRN-1", "SQ *BLUE BOTTLE 4411")])

    assert (await _stored("SQ *BLUE BOTTLE 4411")).rule_fill is None, "each split coffee holds only its first part's category"

    await _mark_split(coffees, is_split=False)
    await _sync(inbox, [_record("TRN-2", "SQ *BLUE BOTTLE 4412")])

    assert (await _stored("SQ *BLUE BOTTLE 4412")).rule_fill == {
        "merchant": _auto(ids["Blue Bottle"]),
        "category": _auto(ids["Coffee"]),
        "tags": [_auto(ids["Treats"])],
    }, "the same six coffees, once unsplit, teach the new coffee, so only the split stopped them"


async def test_a_split_transaction_is_not_counted_as_filed(client):
    """Twelve market trips and three split coffees were filed, and the list counts only the twelve toward the fifty"""
    inbox, ids = await _filed_inbox(client)
    await commit_filed_rows(inbox.user_id, inbox.everyday_id, _market_rows(ids, 12))
    await _mark_split(await commit_filed_rows(inbox.user_id, inbox.everyday_id, _blue_bottle_rows(ids, 3)))

    assert (await _review_page(client, inbox.headers))["rules"]["auto_match_progress"] == {"filed": 12, "needed": _ENOUGH}
