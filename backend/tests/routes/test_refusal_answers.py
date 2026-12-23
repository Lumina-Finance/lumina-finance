"""The answer to a refused request stays small and repeats nothing the request sent"""

import json

import pytest

from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _get_auth_header


async def test_a_large_body_missing_several_fields_is_not_repeated_in_the_answer(client):
    """The answer names each missing field, in a size that doesn't follow the size of the body"""
    resp = await client.post("/auth/signup", json={"x": [0] * 20_000})

    assert resp.status_code == 422
    errors = resp.json()["detail"]
    assert {"type": "missing", "loc": ["body", "email"], "msg": "Field required"} in errors
    assert len(errors) > 1
    assert len(resp.content) < 1_000


async def test_a_missing_email_is_refused_on_its_field(client):
    """The page reads the field and the reason, which stay as they were"""
    resp = await client.post("/auth/signup", json={key: value for key, value in SIGNUP_PAYLOAD.items() if key != "email"})

    assert resp.status_code == 422
    assert resp.json() == {"detail": [{"type": "missing", "loc": ["body", "email"], "msg": "Field required"}]}


async def test_a_row_of_unknown_keys_is_answered_with_a_limited_number_of_errors(client):
    """Each unknown key is an error of its own, and an answer lists only as many as a person could need"""
    headers = _get_auth_header(await _create_user(client))
    row = {"amount": "1.00", "currency": "CAD", "is_transfer": False}

    resp = await client.post("/import-rules/matches", headers=headers, json={"rows": [row | {f"k{n}": 0 for n in range(351)}]})

    assert resp.status_code == 422
    assert len(resp.json()["detail"]) == 350


async def test_a_long_value_quoted_in_a_reason_is_cut_in_the_answer(client):
    """The reason for an unknown kind of condition quotes the kind that was sent, here with half of a character pair"""
    headers = _get_auth_header(await _create_user(client))
    condition = {"kind": "condition", "attribute": "\ud800" + "a" * 5_000, "operator": "is", "value": "in"}
    body = json.dumps({"name": "Rule", "match": "all", "conditions": [condition]})

    resp = await client.post("/import-rules", headers={**headers, "content-type": "application/json"}, content=body)

    assert resp.status_code == 422
    assert [len(error["msg"]) for error in resp.json()["detail"]] == [500]


async def test_a_nul_nested_past_pythons_call_depth_is_refused_with_a_short_place(client):
    """The parser follows a body far deeper than Python lets a function call itself, and the search must too"""
    depth = 5_000
    body = '{"email": ' + "[" * depth + '"\\u0000"' + "]" * depth + "}"

    resp = await client.post("/auth/login", content=body, headers={"content-type": "application/json"})

    assert resp.status_code == 422
    assert resp.json()["detail"][0]["loc"] == ["body", "email", *[0] * 18]


@pytest.mark.parametrize("body", ['{"\\ud800": "\\u0000"}', '{"email": "\\ud800", "password": 1}'])
async def test_half_of_a_character_pair_is_refused_and_not_a_server_error(client, body):
    """JSON can spell half of a character pair, which no answer can carry back as it was sent"""
    resp = await client.post("/auth/login", content=body, headers={"content-type": "application/json"})

    assert resp.status_code == 422
