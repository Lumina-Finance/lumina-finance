"""How the matcher reads the owner's past transactions for a new bank item

Merchant, category and tags are judged apart, each from the closest rows that are alike enough, and
a value is given only where at least two of them agree. Nothing is given before the owner has filed
enough transactions. The routes' tests cover the path through a sync, so these hold the edges of the matcher
"""

import uuid
from datetime import date

import pytest

from app.models.currency import Currency
from app.services.bank_sync import auto_match
from app.services.bank_sync.auto_match import (
    AUTO_MATCH_MIN_HISTORY,
    AutoFill,
    AutoMatchHistory,
    AutoMatchItem,
    HistoryRow,
    auto_fill_to_saved,
    build_history,
    clean_text,
    match_items,
)
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import (
    _build_account,
    _build_bank_transaction,
    _build_category,
    _build_ledger_transaction,
    _build_user,
    _owner_session,
)

ACCOUNT = uuid.uuid4()
OTHER_ACCOUNT = uuid.uuid4()
MARKET, BOTTLE, AMAZON = (uuid.uuid4() for _ in range(3))
GROCERIES, COFFEE, BOOKS, SHOPPING, SALARY = (uuid.uuid4() for _ in range(5))
TREATS, LOCAL = uuid.uuid4(), uuid.uuid4()


def row(
    text: str,
    merchant: uuid.UUID | None = BOTTLE,
    category: uuid.UUID = COFFEE,
    *,
    amount: int | None = -500,
    account: uuid.UUID = ACCOUNT,
    kind: str = "expense",
    tags: tuple[uuid.UUID, ...] = (),
) -> HistoryRow:
    """Return a past transaction, a coffee at Blue Bottle on the owner's account unless told otherwise"""
    return HistoryRow(clean_text(text), amount, account, merchant, category, kind, frozenset(tags))


def filler(count: int = AUTO_MATCH_MIN_HISTORY) -> list[HistoryRow]:
    """Return enough transactions at a market to open the history, resembling nothing else here"""
    return [row("CORNER MARKET", MARKET, GROCERIES, amount=-2500) for _ in range(count)]


def history(*rows: HistoryRow, defaults: dict | None = None, filled: int = AUTO_MATCH_MIN_HISTORY - 1) -> AutoMatchHistory:
    """Return a history of these rows and filler, one short of enough unless told otherwise, so the rows given decide whether it is open"""
    return build_history([*rows, *filler(filled)], defaults or {})


def ask(past: AutoMatchHistory, text: str, amount: int | None = -500, account: uuid.UUID = ACCOUNT) -> AutoFill:
    """Return what the history gives one waiting item"""
    return match_items(past, [AutoMatchItem(text, amount, account)])[0]


@pytest.mark.parametrize(
    ("text", "cleaned"),
    [
        ("SQ *BLUE BOTTLE 4411", "sq blue bottle"),
        ("AMAZON.CA*AB12", "amazon ca ab"),
        ("Café  Müller #0042", "café müller"),
        ("4411 20231004", ""),
        (None, ""),
    ],
)
def test_text_is_compared_in_lowercase_letters_and_digits_with_numbers_taken_out(text, cleaned):
    """Store numbers and references differ between payments to one place, so they never count as a difference"""
    assert clean_text(text) == cleaned


def test_nothing_is_filled_until_enough_transactions_with_a_merchant_are_filed():
    """Forty-nine filed transactions fill nothing and the fiftieth opens it, though a past transaction with no merchant counts for no one"""
    coffees = [row("SQ *BLUE BOTTLE 4400"), row("SQ *BLUE BOTTLE 4401")]
    unmerchanted = [row("OLD SHOP", None) for _ in range(10)]

    assert ask(history(*coffees, filled=AUTO_MATCH_MIN_HISTORY - 3), "SQ *BLUE BOTTLE 4411") == AutoFill()
    assert ask(history(*coffees, *unmerchanted, filled=AUTO_MATCH_MIN_HISTORY - 3), "SQ *BLUE BOTTLE 4411") == AutoFill(), (
        "no merchant, no count"
    )
    assert ask(history(*coffees, filled=AUTO_MATCH_MIN_HISTORY - 2), "SQ *BLUE BOTTLE 4411").merchant_id == BOTTLE


def test_a_merchant_needs_two_alike_rows_that_agree_among_the_closest_five():
    """One alike row is too few, a disagreeing row among the closest five blocks it, and a sixth farther one does not"""
    exact = [row(f"BLUE BOTTLE {number}") for number in range(5)]
    near = row("BLUE BOTTLX", AMAZON)

    assert ask(history(row("BLUE BOTTLE 1")), "BLUE BOTTLE").merchant_id is None, "one row is not agreement"
    assert ask(history(*exact[:2], near, near, near), "BLUE BOTTLE").merchant_id is None, "the near rows are among the closest five"
    assert ask(history(*exact, near), "BLUE BOTTLE").merchant_id == BOTTLE, "the near row is sixth"
    assert ask(history(*exact[:3], row("BLUE BOTTLE", AMAZON), near), "BLUE BOTTLE").merchant_id is None, "an exact row of another merchant"


def test_text_less_alike_than_the_threshold_is_not_alike():
    """Five of nine trigrams shared is a similarity of 5/9, under the threshold, while nine of thirteen is over it"""
    assert ask(history(row("ABCDEF"), row("ABCDEF")), "ABCDEG").merchant_id is None
    assert ask(history(row("BLUEBOTTLE"), row("BLUEBOTTLE")), "BLUEBOTTLX").merchant_id == BOTTLE


def test_a_category_comes_from_rows_of_the_items_direction_only():
    """Income rows never teach an expense, and an item with no amount has no direction to learn a category for"""
    income = [row("BLUE BOTTLE", BOTTLE, SALARY, amount=500, kind="income") for _ in range(3)]
    expenses = [row("BLUE BOTTLE", BOTTLE, COFFEE) for _ in range(3)]

    assert ask(history(*income), "BLUE BOTTLE").category_id is None, "the income rows are of the other direction"
    assert ask(history(*income, *expenses), "BLUE BOTTLE").category_id == COFFEE
    assert ask(history(*expenses), "BLUE BOTTLE", amount=None).category_id is None, "an item with no amount has no direction"


def test_a_row_on_the_items_own_account_outranks_an_equal_row_on_another():
    """Five newer Books rows on another account tie with five Coffee rows on the item's account but for the account bonus"""
    elsewhere = [row("BLUE BOTTLE", BOTTLE, BOOKS, account=OTHER_ACCOUNT) for _ in range(5)]
    here = [row("BLUE BOTTLE", BOTTLE, COFFEE) for _ in range(5)]

    assert ask(history(*elsewhere, *here), "BLUE BOTTLE").category_id == COFFEE


def test_a_row_with_an_amount_nearer_the_items_outranks_an_equal_row_with_a_far_one():
    """Five newer Books rows at four times the amount tie with five Coffee rows near it but for the amount's closeness"""
    far = [row("BLUE BOTTLE", BOTTLE, BOOKS, amount=-2000) for _ in range(5)]
    near = [row("BLUE BOTTLE", BOTTLE, COFFEE, amount=-520) for _ in range(5)]

    assert ask(history(*far, *near), "BLUE BOTTLE").category_id == COFFEE


def test_a_fifth_closest_row_that_disagrees_blocks_the_merchant_and_the_category():
    """Four rows agree and the fifth, the least close, holds another merchant and another category, so neither is filled"""
    agreeing = [row("BLUE BOTTLE", BOTTLE, COFFEE) for _ in range(4)]
    fifth = row("BLUE BOTTLE", AMAZON, BOOKS, amount=-800)

    assert ask(history(*agreeing, fifth), "BLUE BOTTLE") == AutoFill()
    assert ask(history(*agreeing), "BLUE BOTTLE") == AutoFill(BOTTLE, COFFEE), "the control: without the fifth they agree"


def test_a_row_with_no_merchant_among_the_closest_five_blocks_the_merchant():
    """Two Blue Bottle rows and one alike row filed with no merchant are not agreement on Blue Bottle"""
    assert ask(history(row("BLUE BOTTLE"), row("BLUE BOTTLE"), row("BLUE BOTTLE", None)), "BLUE BOTTLE").merchant_id is None


def test_a_similarity_of_exactly_the_threshold_is_alike():
    """Three of the five trigrams of the two texts are shared, which is exactly 0.6"""
    assert ask(history(row("XY"), row("XY")), "XYXY").merchant_id == BOTTLE


def test_a_tie_for_the_fifth_place_goes_to_the_newer_row():
    """Six equally alike rows leave the oldest out, so an odd one that is oldest is never asked and one that is newest is"""
    same = [row("BLUE BOTTLE") for _ in range(5)]
    odd = row("BLUE BOTTLE", AMAZON)

    assert ask(history(*same, odd), "BLUE BOTTLE").merchant_id == BOTTLE
    assert ask(history(odd, *same), "BLUE BOTTLE").merchant_id is None


def test_a_split_category_gives_the_merchants_default_when_it_fits_the_direction():
    """Rows split between two categories give the default, but not a default that is income for money out, and not for an unknown merchant"""
    split = [row("AMAZON", AMAZON, BOOKS), row("AMAZON", AMAZON, GROCERIES)]

    assert ask(history(*split, defaults={AMAZON: (SHOPPING, "expense")}), "AMAZON") == AutoFill(AMAZON, SHOPPING)
    assert ask(history(*split, defaults={AMAZON: (SALARY, "income")}), "AMAZON") == AutoFill(AMAZON)
    assert ask(history(*split), "AMAZON") == AutoFill(AMAZON)


def test_a_category_of_the_wrong_kind_for_the_direction_is_not_filled_and_the_default_stands_in():
    """A refund filed as an expense category is not filled for money in, and the merchant's income default is"""
    refunds = [row("AMAZON REFUND", AMAZON, BOOKS, amount=1500) for _ in range(2)]

    assert ask(history(*refunds), "AMAZON REFUND", amount=1500) == AutoFill(AMAZON)
    assert ask(history(*refunds, defaults={AMAZON: (SALARY, "income")}), "AMAZON REFUND", amount=1500) == AutoFill(AMAZON, SALARY)


def test_a_tag_is_filled_when_at_least_two_of_the_closest_category_rows_all_carry_it():
    """Both coffees carry Treats and only one carries Local, and a single closest row fills no tag"""
    both = [row("BLUE BOTTLE", tags=(TREATS, LOCAL)), row("BLUE BOTTLE", tags=(TREATS,))]

    assert ask(history(*both), "BLUE BOTTLE").tag_ids == (TREATS,)
    assert ask(history(both[0]), "BLUE BOTTLE").tag_ids == ()


def test_a_value_is_saved_as_an_id_marked_as_matched_with_no_rule():
    """Only what is filled is saved, and an item given nothing saves nothing"""
    assert auto_fill_to_saved(AutoFill(BOTTLE, None, (TREATS,))) == {
        "merchant": {"id": str(BOTTLE), "auto_match": True},
        "tags": [{"id": str(TREATS), "auto_match": True}],
    }
    assert auto_fill_to_saved(AutoFill()) is None


async def test_the_history_keeps_only_the_newest_rows_up_to_the_limit_newest_first(monkeypatch):
    """Five accepted transactions read with a limit of three leave the three newest by date, newest first, whatever order they were saved in"""
    monkeypatch.setattr(auto_match, "AUTO_MATCH_HISTORY_LIMIT", 3)
    owner = _build_user("owner@example.com")
    async with TestSession() as session:
        session.add(Currency(id="CAD", name="Canadian Dollar", symbol="$", minor_unit_exponent=2))
        await session.flush()
        session.add(owner)
        await session.flush()
        account, category = _build_account(owner.id), _build_category(owner.id)
        session.add_all([account, category])
        await session.flush()
        for day in (3, 1, 5, 2, 4):
            transaction = _build_ledger_transaction(account, category.id)
            transaction.dt = date(2026, 10, day)
            session.add(transaction)
            await session.flush()
            record = _build_bank_transaction(account, f"TRN-{day}", transaction=transaction)
            record.description = "ABCDE"[day - 1] * 3
            session.add(record)
        await session.commit()

    async with _owner_session(owner.id) as session:
        history = await auto_match.load_history(session, owner.id)

    assert [row.text for row in history.rows] == ["eee", "ddd", "ccc"]
