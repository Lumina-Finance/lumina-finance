"""Whether a category may fill a transaction, given its kind and which way the money went"""

from app.models.base import CategoryKind
from app.schemas.bank_review import CategoryLeftOutReason

# The reasons a rule's category is left out only while its owner holds rules to the direction a category's kind names
OTHER_DIRECTION: frozenset[CategoryLeftOutReason] = frozenset({"expense_for_money_in", "income_for_money_out"})


def category_misfit(kind: str, amount: int | None) -> CategoryLeftOutReason | None:
    """Return why a category of this kind doesn't fit an amount's direction, or None when it does

    A category fits exactly when it is income for money in and expense for money out, so a transfer
    category and the kind of the other direction never do
    """
    if kind == CategoryKind.TRANSFER:
        return "transfer"
    if not amount:
        return "no_direction"
    if amount > 0:
        return None if kind == CategoryKind.INCOME else "expense_for_money_in"
    return None if kind == CategoryKind.EXPENSE else "income_for_money_out"


def rule_category_misfit(kind: str, amount: int | None, *, either_direction: bool) -> CategoryLeftOutReason | None:
    """Return why a category a rule gives is left out of an item, or None when it fills it

    Args:
        kind: The category's kind
        amount: The item's signed amount in minor units, or None when it can't be read
        either_direction: Whether the owner lets rules set an expense category on money in and an income one on money out
    """
    reason = category_misfit(kind, amount)
    return None if either_direction and reason in OTHER_DIRECTION else reason
