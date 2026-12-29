"""Walking an import's rows without holding up the requests the app is answering

A save runs in the same process as every request, so a walk over a whole file of 100,000 rows would stop
the app from answering anyone for as long as it takes
"""

import asyncio
from collections.abc import AsyncIterator, Sequence
from itertools import batched

# Rows worked through before other requests get their turn. A request takes many short steps, such as each of
# its queries, and waits for one of these turns at every step. A turn is therefore kept to a few milliseconds
ROWS_PER_TURN = 100


async def take_turns[Row](rows: Sequence[Row]) -> AsyncIterator[Sequence[Row]]:
    """Hand out rows in order, ROWS_PER_TURN at a time, letting waiting requests run after each turn

    Args:
        rows: Rows in file order

    Yields:
        The next rows, fewer than ROWS_PER_TURN only at the end
    """
    for turn in batched(rows, ROWS_PER_TURN, strict=False):
        yield turn
        await asyncio.sleep(0)
