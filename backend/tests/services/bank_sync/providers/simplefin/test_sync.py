"""SimpleFIN sync tests

Runs a sync job end to end through SimpleFIN and the fake SimpleFIN Bridge. The way the Bridge
stamps bank dates decides which records an import keeps, and a bank login it says needs attention
shows on the account until the bank answers again
"""

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import update

from app.encryption import encrypt
from app.models.bank_connection import BankAccountLink, BankConnection
from app.models.bank_sync_job import BankSyncJobKind
from app.models.bank_transaction import BankTransaction
from app.services.bank_sync.providers.simplefin.adapter import SimpleFinAdapter
from app.services.bank_sync.providers.simplefin.config import PROVIDER_ID
from app.services.bank_sync.status import read_link_statuses
from tests.conftest import TestSession
from tests.routes.support.bank_sync_helpers import _seed_job
from tests.services.bank_sync.providers.simplefin.stand_ins import FakeBridgeScenario
from tests.services.bank_sync.support import (
    _BANK_ID,
    _KNOWN_BANK_IDS,
    _TODAY,
    _bank_transactions,
    _checkpoints,
    _link,
    _run_jobs_until_none_is_due,
    _set_owner_timezone,
)

pytestmark = pytest.mark.usefixtures("worker_sessions")


async def _reach_everyday_chequing(connection: BankConnection, scenario: FakeBridgeScenario, adapter: SimpleFinAdapter) -> None:
    """List Everyday Chequing at Harbour Bank on the fake Bridge, and give the connection access to it"""
    await scenario.change("POST", "/connections", {"conn_id": "CON-harbour", "name": "Harbour Bank", "org_id": "ORG-harbour"})
    bank_account = {
        "id": "ACT-1",
        "name": "Everyday Chequing",
        "conn_id": "CON-harbour",
        "currency": "CAD",
        "balance": "100.00",
        "balance_date": 1791115200,
    }
    await scenario.change("POST", "/accounts", bank_account)
    access_url = await adapter.claim_setup_token(scenario.setup_token)
    async with TestSession() as session:
        await session.execute(
            update(BankConnection)
            .where(BankConnection.id == connection.id)
            .values(provider=PROVIDER_ID, credential_encrypted=encrypt(access_url))
        )
        await session.commit()
    connection.provider = PROVIDER_ID


async def _sync_now(connection: BankConnection, link: BankAccountLink) -> tuple[str, str | None]:
    """Sync the link as Sync now does, returning the state every screen then shows for it and what SimpleFIN said about its bank"""
    await _seed_job(connection, BankSyncJobKind.MANUAL, requested_link_ids=[link.id])
    await _run_jobs_until_none_is_due()
    async with TestSession() as session:
        stored = await session.get(BankAccountLink, link.id)
        sync = (await read_link_statuses(session, [stored], now=datetime.now(UTC)))[link.id].sync
        return sync.state, sync.signin_needed_message


async def test_bank_needing_attention_shows_until_the_bank_answers_again(
    connection, scenario: FakeBridgeScenario, simplefin_reaches_the_fake_bridge: SimpleFinAdapter
):
    """A sign-in problem at Harbour Bank shows SimpleFIN's words in quotation marks until it is gone, though its conn_id is no listed login's

    The entry has the code, the wording and the unlisted conn_id SimpleFIN Bridge really sends, beside usable data
    """
    message = "Connection to Harbour Bank may need attention. Auth required"
    await _reach_everyday_chequing(connection, scenario, simplefin_reaches_the_fake_bridge)
    link = await _link(connection, "ACT-1", import_start=_TODAY - timedelta(days=30), checkpoint=_TODAY - timedelta(days=1))
    assert await _sync_now(connection, link) == ("synced", None)

    await scenario.change("POST", "/errors", {"code": "con.auth", "msg": message, "conn_id": "CON-unlisted"})
    assert await _sync_now(connection, link) == ("bank_signin_needed", f'Reported by SimpleFIN: "{message}"')

    await scenario.change("DELETE", "/errors")
    assert await _sync_now(connection, link) == ("synced", None)


async def test_job_keeps_records_from_the_import_start_on_for_a_user_far_east_of_utc(
    connection, scenario: FakeBridgeScenario, simplefin_reaches_the_fake_bridge: SimpleFinAdapter
):
    """In Tarawa, 12 hours ahead of UTC, an import from 5 July fetches 5 July to 2 October, then 3 October to today

    SimpleFIN Bridge stamps each bank date at noon UTC, midnight starting the next day in Tarawa, so the
    first window brings back 4 July, before the import start and left out, and the second brings back
    2 October. The first window ended too soon for it, and it is kept though it is the checkpoint's own day
    """
    await _set_owner_timezone(connection, ZoneInfo("Pacific/Tarawa"))
    await _reach_everyday_chequing(connection, scenario, simplefin_reaches_the_fake_bridge)
    transactions = [
        {"id": f"TRN-{day}", "posted": day, "amount": "-4.50", "description": "POS 4411 COFFEE"}
        for day in ("2026-07-04", "2026-07-05", "2026-10-02")
    ]
    await scenario.change("POST", "/accounts/ACT-1/transactions", {"transactions": transactions})
    link = await _link(connection, "ACT-1", import_start=date(2026, 7, 5), checkpoint=date(2026, 7, 4))
    _KNOWN_BANK_IDS.update({"TRN-2026-07-05", "TRN-2026-10-02"})
    await _seed_job(connection, BankSyncJobKind.INITIAL)

    await _run_jobs_until_none_is_due()

    assert await _bank_transactions(_BANK_ID, BankTransaction.observed_date) == [
        ("TRN-2026-07-05", date(2026, 7, 5)),
        ("TRN-2026-10-02", date(2026, 10, 2)),
    ]
    assert await _checkpoints(link) == [_TODAY]
