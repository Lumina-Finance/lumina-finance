"""The copy of their data a user takes on the way out of their profile, behind the identity check the deletion asks for"""

import io
import uuid
import zipfile

from sqlalchemy import delete

from app.allowance_hook import AllowanceKind
from app.models.auth import PasswordCredential
from app.services.auth.mfa_challenge import issue_reauth_stepup_proof
from tests.conftest import TestSession
from tests.routes.support import SIGNUP_PAYLOAD, _create_user, _get_auth_header, _link_sign_in_providers
from tests.routes.support.allowance_helpers import install_check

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
