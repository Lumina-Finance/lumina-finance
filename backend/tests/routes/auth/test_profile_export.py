"""The copy of their data a user takes on the way out of their profile, behind the identity check the deletion asks for"""

import io
import uuid
import zipfile
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete

from app.allowance_hook import AllowanceKind
from app.export_ceiling_hook import set_export_ceilings
from app.models.auth import PasswordCredential
from app.services import export_parts
from app.services.auth.mfa_challenge import issue_reauth_stepup_proof
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _create_account, _create_user, _get_auth_header, _link_sign_in_providers
from tests.routes.support.allowance_helpers import install_check
from tests.routes.support.auth_helpers import sign_up_confirmed
from tests.routes.support.transaction_helpers import _create_transaction
from tests.routes.transactions._helpers import _setup_user_with_deps

_PASSWORD = SIGNUP_PAYLOAD["password"]
_EXPORT = "/auth/profile/export"


def _file_names(response) -> list[str]:
    """Return the names of the files in the archive the response holds"""
    return zipfile.ZipFile(io.BytesIO(response.content)).namelist()


async def test_export_with_the_password_gives_the_archive_without_asking_the_check(client):
    """A check refusing every full export still lets the user leave with their data, and is never asked."""
    signup = await _create_user(client)
    asked = install_check(refused={AllowanceKind.FULL_EXPORT})

    response = await client.post(_EXPORT, headers=_get_auth_header(signup), json={"password": _PASSWORD})

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    assert _file_names(response)[0] == "profile.csv"
    assert asked == []


async def test_export_of_one_part_is_part_zero_and_carries_the_last_mark(client):
    """An archive that fits one part still says where it is and that nothing follows it."""
    signup = await _create_user(client)

    response = await client.post(_EXPORT, headers=_get_auth_header(signup), json={"password": _PASSWORD})

    assert response.status_code == 200, response.text
    assert (response.headers["export-part-index"], response.headers["export-last-part"]) == ("0", "true")
    assert "export-next-part" not in response.headers


async def test_export_without_step_up_or_with_a_wrong_password_gives_no_file(client):
    """No step-up, or a wrong password, is refused as the deletion refuses it, and no archive is sent."""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)

    missing = await client.post(_EXPORT, headers=headers)
    wrong = await client.post(_EXPORT, headers=headers, json={"password": "WrongPassword123!"})

    assert (missing.status_code, missing.json()) == (401, {"detail": "Reauthentication required"})
    assert (wrong.status_code, wrong.json()) == (401, {"detail": "Invalid credentials"})


async def test_export_of_a_passwordless_account_spends_the_fresh_provider_proof(client):
    """The proof of a fresh provider sign-in gives the archive once, its cookie is removed, and the same proof gives nothing again."""
    signup = await _create_user(client)
    user_id = uuid.UUID(signup.json()["user"]["id"])
    headers = _get_auth_header(signup)
    await _link_sign_in_providers(user_id, 1)
    async with TestSession() as session:
        await session.execute(delete(PasswordCredential).where(PasswordCredential.user_id == user_id))
        await session.commit()
        proof = await issue_reauth_stepup_proof(session, user_id)

    client.cookies.set("oidc_reauth_stepup", proof)
    accepted = await client.post(_EXPORT, headers=headers)
    assert accepted.status_code == 200, accepted.text
    assert _file_names(accepted)[0] == "profile.csv"
    assert 'oidc_reauth_stepup=""' in accepted.headers["set-cookie"], "the spent proof is removed from the browser"

    client.cookies.set("oidc_reauth_stepup", proof)
    replayed = await client.post(_EXPORT, headers=headers)
    assert (replayed.status_code, replayed.json()) == (401, {"detail": "Reauthentication required"})


async def _leaving_parts(client, headers, first_body, *, stop_after=None, params=None):
    """Ask for part after part as the browser does, the first with the identity check and the others with only the token"""
    responses = []
    token = None
    while True:
        part_headers = {**headers, **({"Export-Part": token} if token else {})}
        response = await client.post(_EXPORT, headers=part_headers, params=params, **({"json": first_body} if token is None else {}))
        responses.append(response)
        token = response.headers.get("export-next-part")
        if token is None or response.status_code != 200 or len(responses) == stop_after:
            return responses


def _archive_files(parts) -> dict[str, bytes]:
    archive = zipfile.ZipFile(io.BytesIO(b"".join(part.content for part in parts)))
    assert archive.testzip() is None
    return {name: archive.read(name) for name in archive.namelist()}


async def test_export_in_parts_joins_into_the_archive_one_part_gives_and_asks_for_the_password_once(client, monkeypatch):
    """A valid continuation needs no password, and the parts joined hold every file exactly as a single part does."""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    whole = _archive_files(await _leaving_parts(client, headers, {"password": _PASSWORD}))

    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 200)
    parts = await _leaving_parts(client, headers, {"password": _PASSWORD})

    assert len(parts) > 3
    assert [part.status_code for part in parts] == [200] * len(parts)
    assert _archive_files(parts) == whole


async def test_export_continuation_of_a_forged_other_users_or_expired_token_gets_410_and_no_file(client, monkeypatch, freeze_now):
    """A token is good only for the user it was made for, as this server signed it, and for ten minutes."""
    signup = await _create_user(client)
    headers = _get_auth_header(signup)
    other = await sign_up_confirmed(client, {**SIGNUP_PAYLOAD, "email": "other@example.com"})
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 200)
    start = datetime(2026, 3, 15, 15, 0, tzinfo=UTC)
    freeze_now(export_parts, start)
    [first] = await _leaving_parts(client, headers, {"password": _PASSWORD}, stop_after=1)
    token = first.headers["export-next-part"]
    forged = token[:-3] + ("AAA" if not token.endswith("AAA") else "BBB")

    async def continue_with(part_headers, part):
        return await client.post(_EXPORT, headers={**part_headers, "Export-Part": part})

    answers = [
        await continue_with(headers, forged),
        await continue_with(_get_auth_header(other), token),
    ]
    freeze_now(export_parts, start + timedelta(minutes=11))
    answers.append(await continue_with(headers, token))

    expected = (410, {"detail": export_parts.EXPORT_STOPPED_DETAIL})
    assert [(answer.status_code, answer.json()) for answer in answers] == [expected] * 3
    assert all("export-next-part" not in answer.headers for answer in answers)


async def test_export_of_a_range_in_parts_keeps_the_range_in_every_part(client, monkeypatch):
    """The copy taken on the way out follows the chosen days in every part, as the export from Settings does."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    for year in range(2018, 2026):
        assert (await _create_transaction(client, headers, account_id, category_id, dt=f"{year}-06-15")).status_code == 201
    ranged = {"from_date": "2020-01-01", "to_date": "2022-12-31"}
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 200)

    parts = await _leaving_parts(client, headers, {"password": _PASSWORD}, params=ranged)

    assert len(parts) > 2
    assert [part.status_code for part in parts] == [200] * len(parts)
    rows = _archive_files(parts)["transactions.csv"].decode("utf-8-sig").splitlines()[1:]
    assert [row.split(",")[1] for row in rows] == ["2022-06-15", "2021-06-15", "2020-06-15"]


async def test_export_of_a_range_over_the_ceiling_is_refused_before_the_password_is_spent(client):
    """The ceiling holds for the copy on the way out too, and is asked before the identity check, so no proof is spent on it."""
    headers, account_id, category_id = await _setup_user_with_deps(client)
    for year in range(2018, 2026):
        assert (await _create_transaction(client, headers, account_id, category_id, dt=f"{year}-06-15")).status_code == 201
    set_export_ceilings(full_export_rows=3)

    refused = await client.post(_EXPORT, headers=headers, json={"password": "not the password"})
    served = await client.post(_EXPORT, headers=headers, params={"to_date": "2020-06-15"}, json={"password": _PASSWORD})

    assert refused.status_code == 422
    assert refused.json() == {
        "detail": "This export is too large, so please choose an end date of Jun 14, 2021 or earlier, or a shorter range",
        "export_too_large": {"latest_end": "2021-06-14"},
    }
    assert served.status_code == 200


async def test_export_whose_data_changes_between_parts_gets_409_and_no_more_parts(client, monkeypatch):
    """A part read after the data changed would join into a file mixing two states, so the export stops."""
    headers, _, _ = await _setup_user_with_deps(client)
    monkeypatch.setattr(export_parts, "PART_BUDGET_BYTES", 200)
    [first] = await _leaving_parts(client, headers, {"password": _PASSWORD}, stop_after=1)
    assert (await _create_account(client, headers, name="Opened since")).status_code == 201

    changed = await client.post(_EXPORT, headers={**headers, "Export-Part": first.headers["export-next-part"]})

    assert (changed.status_code, changed.json()) == (409, {"detail": export_parts.DATA_CHANGED_DETAIL})
    assert "export-next-part" not in changed.headers
