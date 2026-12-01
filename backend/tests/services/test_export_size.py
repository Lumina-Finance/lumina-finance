"""Where an export's rows run out of room, as the latest end date a range may have"""

from datetime import date

import pytest

from app.services.export_size import find_latest_fitting_end

JUNE_1 = date(2025, 6, 1)
JUNE_2 = date(2025, 6, 2)
JUNE_9 = date(2025, 6, 9)


@pytest.mark.parametrize(
    ("days", "ceiling", "expected"),
    [
        pytest.param([(JUNE_1, 2), (JUNE_2, 2), (JUNE_9, 2)], 3, JUNE_1, id="the day before the first day over"),
        pytest.param([(JUNE_1, 2), (JUNE_9, 2)], 3, date(2025, 6, 8), id="a gap of days keeps the end next to the day over"),
        pytest.param([(JUNE_1, 4), (JUNE_2, 1)], 3, None, id="the first day alone over names no end, since it would fall before the start"),
    ],
)
def test_the_end_named_is_never_before_the_first_day_with_rows(days, ceiling, expected):
    """The answer is the day before the first overflowing day, and none when that would fall before the range's first day"""
    result = find_latest_fitting_end(days, ceiling)

    assert result == expected
    assert result is None or result >= days[0][0]
