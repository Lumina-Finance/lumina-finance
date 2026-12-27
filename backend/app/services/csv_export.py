"""Helpers shared by every export that writes CSV text for a download"""

import csv
import io
import re
from decimal import Decimal

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

# Rows read and written per round of lookups, so memory stays bounded however long the export is
EXPORT_CHUNK_SIZE = 500

# Marks the file as UTF-8 for spreadsheet apps that would otherwise read accents as another encoding
UTF8_BYTE_ORDER_MARK = "﻿"

CSV_MEDIA_TYPE = "text/csv; charset=utf-8"

# A spreadsheet reads a cell starting with one of these as a formula, so text cells starting with one
# get a leading apostrophe. The spreadsheet hides it and treats the rest as plain text
FORMULA_TRIGGER_CHARACTERS = ("=", "+", "-", "@", "\t", "\r", "\n")

# A spreadsheet set to split on another separator than the comma starts a new cell at each of these, even
# inside a quoted cell. A formula there gets an apostrophe of its own, past any spaces and quotes before it
_FORMULA_AFTER_SEPARATOR = re.compile(r"""([;|\t\r\n][ "]*)(?=[=+\-@])""")


def neutralize_spreadsheet_formula(text: str) -> str:
    """Return text that a spreadsheet shows as text instead of running any part of it as a formula

    Args:
        text: Text typed by a user or brought in by an import

    Returns:
        The text, with an apostrophe where the cell, or a part a spreadsheet may split off it, would start
        a formula
    """
    guarded = _FORMULA_AFTER_SEPARATOR.sub(r"\1'", text)
    if text.startswith(FORMULA_TRIGGER_CHARACTERS):
        return "'" + guarded
    return guarded


def format_minor_units(amount: int, exponent: int) -> str:
    """Write integer minor units as a plain decimal in major units without rounding

    Args:
        amount: Signed amount in minor units
        exponent: Minor-unit exponent of the amount's currency

    Returns:
        The amount with exactly ``exponent`` decimals, such as ``-12.50``
    """
    return f"{Decimal(amount).scaleb(-exponent):.{exponent}f}"


async def count_rows(db: AsyncSession, query: Select) -> int:
    """Return how many rows a query would give, counted in the database before any row is read"""
    return await db.scalar(select(func.count()).select_from(query.order_by(None).subquery())) or 0


def write_csv_rows(rows: list[list[str]] | list[tuple[str, ...]]) -> str:
    """Return rows as CSV text, quoting any cell holding a comma, quote or line break"""
    buffer = io.StringIO()
    csv.writer(buffer).writerows(rows)
    return buffer.getvalue()
