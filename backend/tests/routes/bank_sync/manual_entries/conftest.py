import importlib

import pytest

from tests.routes.support.manual_entry_helpers import NOW


@pytest.fixture(autouse=True)
def _pinned_now(pin_clock):
    """Pin the time the starting balance route reads to 11pm on 3 October in Toronto, the day it dates the balance"""
    pin_clock(NOW, importlib.import_module("app.routes.accounts.starting_balance_helpers"))
