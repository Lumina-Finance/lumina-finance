"""What a bank sync does when the allowance check refuses the new items it brought

A sync that stores items its owner has no room for grows what the account stores past what the check
allows, and one that moves its checkpoint over days it stored nothing for loses those transactions
for good. The check's sentence is what the link shows, and nobody is emailed, since waiting for room
is not a failure of the bank
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, date, datetime

import pytest

from app.allowance_hook import AllowanceKind
from app.models.bank_sync_job import BankSyncJobKind
from app.models.bank_transaction import BankTransaction
from app.services.bank_sync.providers.contract import FetchResult, ProviderRecord
from app.services.bank_sync.worker import run_jobs
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.routes.support.bank_sync_helpers import _attempts, _seed_job
from tests.services.bank_sync.fake_provider import _bank_account
from tests.services.bank_sync.support import _KNOWN_BANK_IDS, _TODAY, _bank_transactions, _checkpoints, _link

pytestmark = pytest.mark.usefixtures("worker_sessions")


@pytest.fixture
def provider(fake_provider):
    """The scripted fake serving the connection's provider"""
    return fake_provider


# Yesterday's daily sync left a link complete through 3 October
_YESTERDAYS_SYNC = datetime(2026, 10, 3, 9, 0, tzinfo=UTC)
_THROUGH_YESTERDAY = {
    "import_start": date(2026, 1, 1),
    "checkpoint": date(2026, 10, 3),
    "last_success_at": _YESTERDAYS_SYNC,
    "importing": False,
}


def _coffee(external_id: str) -> ProviderRecord:
    """Return a booked $4.50 coffee on 2 October as the provider sends it"""
    _KNOWN_BANK_IDS.add(external_id)
    return ProviderRecord(
        external_id=external_id,
        date=date(2026, 10, 2),
        amount=-450,
        raw_amount="-4.50",
        description="POS 4411 COFFEE",
        pending=False,
        note="POS 4411 COFFEE",
        merchant=None,
    )


def _removed(external_id: str) -> ProviderRecord:
    """Return the coffee as the provider sends it when it reports the transaction removed"""
    return replace(_coffee(external_id), removed=True)


def _returned(*records: ProviderRecord, savings: Sequence[ProviderRecord] = ()) -> FetchResult:
    """Return a response bringing Everyday back whole with the records, and Savings too when it has any"""
    accounts = [_bank_account("ACT-everyday", records=list(records))]
    if savings:
        accounts.append(_bank_account("ACT-savings", records=list(savings)))
    return FetchResult(accounts=tuple(accounts))


async def _sync_once(connection, provider, *records: ProviderRecord, savings: Sequence[ProviderRecord] = (), asked_for=()) -> None:
    """Run one manual sync job of the connection against a response holding the records, for the links the user pressed Sync now on"""
    provider.outcomes = [_returned(*records, savings=savings)]
    await _seed_job(connection, BankSyncJobKind.MANUAL, requested_link_ids=[link.id for link in asked_for])
    assert await run_jobs(1) == 1


async def test_a_refused_sync_stores_nothing_keeps_the_checkpoint_and_shows_the_checks_sentence(connection, provider, sent_action_emails):
    """The coffee isn't stored and Everyday's checkpoint stays on 3 October, the link shows the sentence and nobody is emailed

    The sync is told how many new items it brings, and once the check allows it, pressing Sync now
    reads the same days again and stores the coffee
    """
    link = await _link(connection, "ACT-everyday", **_THROUGH_YESTERDAY)
    asked = install_check(refused={AllowanceKind.TRANSACTION})

    await _sync_once(connection, provider, _coffee("TRN-coffee"))

    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 1)]
    assert await _bank_transactions(BankTransaction.description) == [], "a refused sync stored an item"
    assert await _checkpoints(link) == [date(2026, 10, 3)], "a refused sync moved the checkpoint over days it stored nothing for"
    [(last_success_at, _, reason, retry_count, next_attempt_at)] = await _attempts(link)
    assert (last_success_at, reason, retry_count) == (_YESTERDAYS_SYNC, ALLOWANCE_REASON, 0)
    assert next_attempt_at is not None, "a refused link was left with no next sync"
    assert sent_action_emails == []

    install_check()
    await _sync_once(connection, provider, _coffee("TRN-coffee"), asked_for=[link])

    assert await _bank_transactions(BankTransaction.description) == [("POS 4411 COFFEE",)]
    assert await _checkpoints(link) == [_TODAY]
    [(_, _, reason, *_)] = await _attempts(link)
    assert reason is None, "the sentence stayed on the link after the sync succeeded"


async def test_a_sync_whose_records_are_all_stored_already_asks_nothing(connection, provider):
    """A bank resending the coffee adds no new item, so a check that refuses every addition is never asked and the sync succeeds"""
    link = await _link(connection, "ACT-everyday", **_THROUGH_YESTERDAY)
    await _sync_once(connection, provider, _coffee("TRN-coffee"))
    asked = install_check(refused={AllowanceKind.TRANSACTION})
    fetched = len(provider.fetches)

    await _sync_once(connection, provider, _coffee("TRN-coffee"), asked_for=[link])

    assert len(provider.fetches) == fetched + 1, "the second sync never reached the bank, so it proves nothing"
    assert [request for request in asked if request.kind == AllowanceKind.TRANSACTION] == []
    assert await _bank_transactions(BankTransaction.description) == [("POS 4411 COFFEE",)]
    [(_, _, reason, *_)] = await _attempts(link)
    assert reason is None


async def test_a_sync_bringing_only_pending_or_removed_records_asks_nothing(connection, provider):
    """A pending record and one the bank reports removed add no item, so a check refusing every addition is never asked"""
    link = await _link(connection, "ACT-everyday", **_THROUGH_YESTERDAY)
    asked = install_check(refused={AllowanceKind.TRANSACTION})
    pending = replace(_coffee("TRN-pending"), pending=True)

    await _sync_once(connection, provider, pending, _removed("TRN-removed"))

    assert [request for request in asked if request.kind == AllowanceKind.TRANSACTION] == []
    assert await _checkpoints(link) == [_TODAY]
    [(_, _, reason, *_)] = await _attempts(link)
    assert reason is None


async def test_a_sync_bringing_new_items_for_two_links_asks_once_for_both_and_holds_both_back(connection, provider):
    """One item for Everyday and one for Savings are a single ask of two when the check refuses, and neither link stores or moves on"""
    everyday = await _link(connection, "ACT-everyday", **_THROUGH_YESTERDAY)
    savings = await _link(connection, "ACT-savings", **_THROUGH_YESTERDAY)
    asked = install_check(refused={AllowanceKind.TRANSACTION})

    await _sync_once(connection, provider, _coffee("TRN-coffee"), savings=[_coffee("TRN-interest")])

    assert [(request.held, request.adding) for request in asked if request.kind == AllowanceKind.TRANSACTION] == [(0, 2)]
    assert await _bank_transactions(BankTransaction.description) == []
    for link in (everyday, savings):
        assert await _checkpoints(link) == [date(2026, 10, 3)]
        [(_, _, reason, *_)] = await _attempts(link)
        assert reason == ALLOWANCE_REASON
