"""Installing an allowance check that refuses, as code built on the app would, and the second currency its currency tests use"""

from collections.abc import Collection

from app.allowance_hook import AllowanceKind, AllowanceRequest, Refusal, set_allowance_check
from app.models.currency import Currency
from tests.conftest import TestSession

# The sentence a refusing check gives
ALLOWANCE_REASON = "This server allows no more of these"


def install_check(
    *, refused: Collection[AllowanceKind] = (), maximum: int | None = None, reason: str = ALLOWANCE_REASON
) -> list[AllowanceRequest]:
    """Install a check refusing every request of the kinds in refused, and a record request that would take its holdings past the maximum

    Args:
        refused: The kinds refused whatever the user holds
        maximum: The most of a record kind a user may hold
        reason: The sentence a refusal gives

    Returns:
        The requests the check is asked, filled as they come in
    """
    asked: list[AllowanceRequest] = []

    async def check(request: AllowanceRequest) -> Refusal | None:
        asked.append(request)
        over_maximum = maximum is not None and request.held is not None and request.held + request.adding > maximum
        return Refusal(reason) if request.kind in refused or over_maximum else None

    set_allowance_check(check)
    return asked


def limit_stored_transactions(maximum: int, *, reason: str = ALLOWANCE_REASON) -> list[AllowanceRequest]:
    """Install a check refusing an add that would take the user's stored transactions past the maximum, and allowing everything else

    Returns:
        The requests the check is asked, filled as they come in
    """
    asked: list[AllowanceRequest] = []

    async def check(request: AllowanceRequest) -> Refusal | None:
        asked.append(request)
        over = request.kind == AllowanceKind.TRANSACTION and request.held + request.adding > maximum
        return Refusal(reason) if over else None

    set_allowance_check(check)
    return asked


def refuse_other_currencies() -> list[AllowanceRequest]:
    """Install a check refusing records in another currency, and return the requests it is asked"""
    return install_check(refused={AllowanceKind.FOREIGN_CURRENCIES})


async def seed_usd_currency() -> None:
    """Insert the US dollar, the currency a user whose main currency is the default Canadian dollar holds as another currency"""
    async with TestSession() as session:
        session.add(Currency(id="USD", name="US Dollar", symbol="$", minor_unit_exponent=2))
        await session.commit()


async def seed_eur_currency() -> None:
    """Insert the euro, a third currency beside the Canadian dollar and the US dollar"""
    async with TestSession() as session:
        session.add(Currency(id="EUR", name="Euro", symbol="€", minor_unit_exponent=2))
        await session.commit()
