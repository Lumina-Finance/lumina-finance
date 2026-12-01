"""The read-only check's answer: it needs words to show, a link needs its label and an http address, and its digest follows it"""

import uuid

import pytest

from app.read_only_hook import ReadOnly, find_read_only, set_read_only_check
from app.services.read_only.changes import read_only_token


@pytest.mark.parametrize(
    ("title", "reason"),
    [
        pytest.param("", "Paused", id="empty-title"),
        pytest.param("  ", "Paused", id="blank-title"),
        pytest.param("Read only", "", id="empty-reason"),
    ],
)
def test_a_blank_title_or_reason_is_refused(title, reason):
    """The notice is never drawn with an empty title, which would also leave it unnamed for a screen reader"""
    with pytest.raises(ValueError, match="needs a title and a reason"):
        ReadOnly(title=title, reason=reason)


@pytest.mark.parametrize(
    ("label", "url"),
    [
        pytest.param("Help", None, id="label-without-address"),
        pytest.param(None, "https://example.com", id="address-without-label"),
        pytest.param("Help", "javascript:alert(1)", id="script-address"),
        pytest.param("Help", "example.com/help", id="address-without-scheme"),
    ],
)
def test_a_link_missing_a_part_or_not_an_http_address_is_refused(label, url):
    """The browser is never handed half a link or an address it would run"""
    with pytest.raises(ValueError, match="read-only link"):
        ReadOnly(title="Read only", reason="Paused", link_label=label, link_url=url)


@pytest.mark.parametrize("url", ["https://example.com/help", "HTTP://example.com"])
def test_an_http_link_with_its_label_is_kept(url):
    """Either scheme, in any case, is a link the browser opens"""
    assert ReadOnly(title="Read only", reason="Paused", link_label="Help", link_url=url).link_url == url


async def test_an_answer_that_is_neither_none_nor_read_only_raises():
    """A mistake in the check fails the request rather than letting a change through"""

    async def check(_user_id: uuid.UUID) -> bool:
        return True

    set_read_only_check(check)

    with pytest.raises(TypeError, match="not None or a ReadOnly"):
        await find_read_only(uuid.uuid4())


def test_the_digest_is_the_same_for_the_same_answer_and_changes_with_any_part_of_it():
    """The browser refetches the notice only when the digest changes, so a new title or link alone must change it too"""
    link = {"link_label": "Help", "link_url": "https://example.com/help"}
    answer = ReadOnly(title="Read only", reason="Paused", **link)

    assert read_only_token(ReadOnly(title="Read only", reason="Paused", **link)) == read_only_token(answer)
    assert read_only_token(ReadOnly(title="Suspended", reason="Paused", **link)) != read_only_token(answer)
    assert read_only_token(ReadOnly(title="Read only", reason="Moving", **link)) != read_only_token(answer)
    assert read_only_token(
        ReadOnly(title="Read only", reason="Paused", link_label="Help", link_url="https://example.com/other")
    ) != read_only_token(answer)
    assert read_only_token(
        ReadOnly(title="Read only", reason="Paused", link_label="Other", link_url="https://example.com/help")
    ) != read_only_token(answer)
    assert read_only_token(ReadOnly(title="Read only", reason="Paused")) != read_only_token(answer)
