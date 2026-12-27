"""Errors the shared merchant and tag name checks raise before any name is written, and the early count of new tags

The name checks refuse a name too long for its column, which the request schema also refuses before a route
ever sees it, so calling the function directly is what reaches them.
"""

import uuid

import pytest
from fastapi import HTTPException

from app.allowance_hook import AllowanceKind
from app.schemas.import_run import TransactionImportTagMapping
from app.services.importers.shared import tags as tags_service
from app.services.importers.shared.merchants import ImportMerchants, create_missing_import_merchants
from app.services.importers.shared.name_keys import load_import_name_keys
from app.services.importers.shared.stats import ImportStats
from app.services.importers.shared.tags import ImportTags, create_missing_import_tags, load_import_tags
from tests.conftest import TestSession
from tests.routes.support.allowance_helpers import ALLOWANCE_REASON, install_check
from tests.services.importers._helpers import _seed_user


async def test_a_merchant_name_over_the_column_limit_is_refused():
    """A 300-character merchant name raises before anything is inserted."""
    async with TestSession() as session:
        name = "A" * 300
        merchants = ImportMerchants(existing_by_name_key={})

        with pytest.raises(HTTPException) as exc_info:
            await create_missing_import_merchants(session, uuid.uuid4(), [name], [], merchants, ImportStats())

        assert exc_info.value.status_code == 422
        assert exc_info.value.detail == f"Merchant name is too long: {name[:28]}"


async def test_merchant_keys_for_a_file_of_every_size_are_worked_out_by_the_database():
    """A file's merchant names go to the database as one parameter, past the driver's limit on parameters."""
    async with TestSession() as session:
        names = [f"Merchant {index}" for index in range(40_000)] + ["İstanbul Kebap"]

        keys = await load_import_name_keys(session, names)

        assert len(keys) == 40_001
        assert keys["İstanbul Kebap"] == "istanbul kebap"


async def test_a_tag_name_over_the_column_limit_is_refused():
    """A 65-character tag name raises before anything is inserted."""
    async with TestSession() as session:
        name = "B" * 65

        with pytest.raises(HTTPException) as exc_info:
            await create_missing_import_tags(session, uuid.uuid4(), [name], [], ImportTags(existing_by_key={}), ImportStats())

        assert exc_info.value.status_code == 422
        assert exc_info.value.detail == f"Tag name is too long: {name[:28]}"


async def test_two_answers_for_one_tag_name_are_refused_at_the_commit_too():
    """A run cannot hold the pair, so only a request built by hand reaches this, and it still writes nothing."""
    async with TestSession() as session:
        answers = [TransactionImportTagMapping(source="Trip", skip=True), TransactionImportTagMapping(source="TRIP", create={"name": "Travel"})]

        with pytest.raises(HTTPException) as exc_info:
            await create_missing_import_tags(session, uuid.uuid4(), ["Trip"], answers, ImportTags(existing_by_key={}), ImportStats())

        assert exc_info.value.status_code == 422
        assert exc_info.value.detail == "The tag source TRIP is answered twice"


async def test_an_answer_pointing_at_a_tag_that_is_gone_is_refused_at_the_commit():
    """A tag deleted between staging and the commit is refused, rather than filing rows under nothing."""
    async with TestSession() as session:
        answers = [TransactionImportTagMapping(source="Trip", tag_id=uuid.uuid4())]

        with pytest.raises(HTTPException) as exc_info:
            await create_missing_import_tags(session, uuid.uuid4(), ["Trip"], answers, ImportTags(existing_by_key={}), ImportStats())

        assert exc_info.value.status_code == 422
        assert (
            exc_info.value.detail
            == 'The tag chosen for "Trip" is no longer available, so go back to Tag matching and choose another tag or skip it'
        )


async def test_a_file_of_far_too_many_tags_is_refused_before_its_names_are_matched(monkeypatch):
    """A check allowing 1,000 tags refuses 21,000 new ones, told how many there are, with none of them sent to the database"""
    matched = []

    async def record(db, names):
        matched.append(names)
        return await load_import_name_keys(db, names)

    monkeypatch.setattr(tags_service, "load_import_name_keys", record)
    asked = install_check(maximum=1_000)
    names = [f"Tag {index}" for index in range(20_000)]

    # Each name is in the file twice, once in capitals, and makes one tag
    names += [name.upper() for name in names]

    # Another 1,000 names are corrected by hand, each to a new tag
    names += [f"Typo {index}" for index in range(1_000)]
    answers = [TransactionImportTagMapping(source=f"Typo {index}", create={"name": f"Fixed {index}"}) for index in range(1_000)]
    async with TestSession() as session:
        with pytest.raises(HTTPException) as refused:
            await create_missing_import_tags(session, uuid.uuid4(), names, answers, ImportTags(existing_by_key={}), ImportStats())

    assert (refused.value.status_code, refused.value.detail) == (403, ALLOWANCE_REASON)
    assert [(request.kind, request.adding) for request in asked] == [(AllowanceKind.TAG, 21_000)]
    assert matched == []


@pytest.mark.parametrize(("new_tags", "asks"), [(4_999, [4_999]), (5_000, [5_000, 5_000])])
async def test_the_check_is_asked_early_only_from_5000_new_tags(new_tags, asks):
    """A smaller file is asked about once, right before its tags are written"""
    asked = install_check()

    async with TestSession() as session:
        user_id = (await _seed_user(session)).id
        names = [f"New {index}" for index in range(new_tags)]
        await create_missing_import_tags(session, user_id, names, [], ImportTags(existing_by_key={}), ImportStats())

    assert [request.adding for request in asked] == asks


async def test_tags_the_user_has_or_answered_take_no_room():
    """With 3,000 tags and room for 5,000 more, a file of those 3,000, 1,000 answered names and 5,000 new ones is saved"""
    # The last two are names whose capitals Python folds in another way than the database
    held = [*(f"held {index}" for index in range(2_998)), "istanbul", "οδοσ"]
    file_names = [*(f"HELD {index}" for index in range(2_998)), "İSTANBUL", "ΟΔΟΣ"]
    file_names += [f"Answered {index}" for index in range(1_000)] + [f"New {index}" for index in range(5_000)]
    stats = ImportStats()

    async with TestSession() as session:
        user_id = (await _seed_user(session)).id
        await create_missing_import_tags(session, user_id, held, [], ImportTags(existing_by_key={}), ImportStats())
        tags = await load_import_tags(session, user_id)
        answers = [TransactionImportTagMapping(source=f" answered {index} ", skip=True) for index in range(998)]
        answers.append(TransactionImportTagMapping(source="answered 998", tag_id=tags.existing_by_key["held 0"].id))
        answers.append(TransactionImportTagMapping(source="answered 999", create={"name": "Held 1"}))
        asked = install_check(maximum=8_000)

        await create_missing_import_tags(session, user_id, file_names, answers, tags, stats)

    assert [request.adding for request in asked] == [5_000, 5_000]
    assert stats.tags_created == 5_000
