"""The daily bank sync time a profile update takes

Guards against saving a time the settings page doesn't offer, which the database would refuse with
a server error rather than a message on the field
"""

import pytest
from pydantic import ValidationError

from app.schemas.user import UpdateProfileRequest


@pytest.mark.parametrize("value", ["00:00", "07:30", "18:00:00", "23:30"])
def test_profile_update_takes_a_daily_sync_time_on_the_hour_or_half_hour(value):
    """Midnight, a half hour, the default with seconds written out and the last half hour are taken"""
    assert UpdateProfileRequest(bank_sync_time=value).bank_sync_time is not None


@pytest.mark.parametrize("value", ["18:15", "18:30:05", "18:00:00.5", "18:00+02:00", "25:00", "evening"])
def test_profile_update_refuses_any_other_daily_sync_time(value):
    """A quarter hour, stray seconds or fractions, a time with its own offset, an hour past 23 and words are refused"""
    with pytest.raises(ValidationError):
        UpdateProfileRequest(bank_sync_time=value)
