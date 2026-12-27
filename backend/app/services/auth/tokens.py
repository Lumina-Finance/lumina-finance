"""JWT token creation helpers"""

import uuid
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey

from app.config.jwt import (
    JWT_ACCESS_KID,
    JWT_ACCESS_PRIVATE_KEY,
    JWT_ACCESS_PUBLIC_KEY,
    JWT_ACCESS_SECOND_KEY,
    JWT_ACCESS_TOKEN_EXPIRE_SECONDS,
    JWT_ALGORITHM,
    JWT_ISSUER,
    JWT_REFRESH_KID,
    JWT_REFRESH_PRIVATE_KEY,
    JWT_REFRESH_TOKEN_EXPIRE_SECONDS,
)
from app.config.oidc import (
    OIDC_ONBOARDING_TOKEN_EXPIRE_SECONDS,
    OIDC_REAUTH_STEPUP_TOKEN_EXPIRE_SECONDS,
)
from app.config.registration import SIGNUP_CONFIRMATION_TOKEN_EXPIRE_SECONDS
from app.config.two_factor import MFA_CHALLENGE_TOKEN_EXPIRE_SECONDS
from app.models.base import AuthTokenKind

# Token use claim for the step-up challenge
MFA_CHALLENGE_TOKEN_USE = "mfa_challenge"  # noqa: S105 — token use claim, not a secret

# Token use claim for the OIDC signup completion bridge
OIDC_ONBOARDING_TOKEN_USE = "oidc_onboarding"  # noqa: S105 - token use claim, not a secret

# Token use claim for the emailed sign-up confirmation link
SIGNUP_CONFIRMATION_TOKEN_USE = "signup_confirmation"  # noqa: S105 - token use claim, not a secret

# Token use claim authorizing a first password after an OIDC reauth
OIDC_REAUTH_STEPUP_TOKEN_USE = "oidc_reauth_stepup"  # noqa: S105 - token use claim, not a secret

# Token use claim for the code a web sign-in hands to a native app
NATIVE_HANDOFF_TOKEN_USE = "native_handoff"  # noqa: S105 - token use claim, not a secret

# Long enough for the system sheet to close and the app to exchange the code, and no longer
NATIVE_HANDOFF_TOKEN_EXPIRE_SECONDS = 60


def access_public_keys() -> list[tuple[str, RSAPublicKey]]:
    """Return the ID and public key of each access key the key set publishes, the signing key first"""
    if JWT_ACCESS_SECOND_KEY is None:
        return [(JWT_ACCESS_KID, JWT_ACCESS_PUBLIC_KEY)]
    return [(JWT_ACCESS_KID, JWT_ACCESS_PUBLIC_KEY), JWT_ACCESS_SECOND_KEY]


def access_verification_key(token: str) -> RSAPublicKey:
    """Return the public key to check a token signed with an access key against

    A token whose header names the second key's ID is checked against the second key, and every other token
    against the signing key, its ID unread as before a second key existed. The header only picks between the
    app's own keys, since the signature is still checked against the key picked

    Raises:
        PyJWTError: A second key is set and the token's header cannot be read
    """
    if JWT_ACCESS_SECOND_KEY is not None:
        second_kid, second_key = JWT_ACCESS_SECOND_KEY
        if jwt.get_unverified_header(token).get("kid") == second_kid:
            return second_key
    return JWT_ACCESS_PUBLIC_KEY


def create_access_token(user_id: uuid.UUID, session_id: uuid.UUID) -> tuple[str, uuid.UUID, datetime]:
    """Create a short-lived JWT access token

    Args:
        user_id: User identifier to embed as the token subject
        session_id: Shared session identifier for the access and refresh pair

    Returns:
        Encoded JWT, token identifier, and expiration timestamp
    """
    token = _create_signed_token(
        user_id,
        session_id,
        expires_in_seconds=JWT_ACCESS_TOKEN_EXPIRE_SECONDS,
        private_key=JWT_ACCESS_PRIVATE_KEY,
        key_id=JWT_ACCESS_KID,
        token_use=AuthTokenKind.ACCESS.value,
    )
    return token


def decode_access_token(access_token: str) -> dict[str, Any]:
    """Return decoded access token claims

    Args:
        access_token: Encoded access JWT string

    Returns:
        Decoded access token claims

    Raises:
        PyJWTError: Access token cannot be decoded or verified
    """
    payload = jwt.decode(
        access_token,
        access_verification_key(access_token),
        algorithms=[JWT_ALGORITHM],
        issuer=JWT_ISSUER,
        audience=AuthTokenKind.ACCESS.value,
    )
    if payload.get("token_use") != AuthTokenKind.ACCESS.value:
        raise jwt.InvalidTokenError("Invalid token use")
    return payload


def create_refresh_token(user_id: uuid.UUID, session_id: uuid.UUID) -> tuple[str, uuid.UUID, datetime]:
    """Create a longer-lived JWT refresh token

    Args:
        user_id: User identifier to embed as the token subject
        session_id: Shared session identifier for refresh rotation and logout

    Returns:
        Encoded JWT, token identifier, and expiration timestamp
    """
    token = _create_signed_token(
        user_id,
        session_id,
        expires_in_seconds=JWT_REFRESH_TOKEN_EXPIRE_SECONDS,
        private_key=JWT_REFRESH_PRIVATE_KEY,
        key_id=JWT_REFRESH_KID,
        token_use=AuthTokenKind.REFRESH.value,
    )
    return token


def create_mfa_challenge_token(user_id: uuid.UUID) -> tuple[str, uuid.UUID, datetime]:
    """Create a short-lived second-factor challenge token signed with the access RSA private key

    Args:
        user_id: User identifier to embed as the token subject

    Returns:
        Encoded JWT, token identifier, and expiration timestamp
    """
    token = _create_signed_token(
        user_id,
        expires_in_seconds=MFA_CHALLENGE_TOKEN_EXPIRE_SECONDS,
        private_key=JWT_ACCESS_PRIVATE_KEY,
        key_id=JWT_ACCESS_KID,
        token_use=MFA_CHALLENGE_TOKEN_USE,
    )
    return token


def create_oidc_onboarding_token(
    provider_slug: str,
    subject: str,
    email: str,
    email_verified: bool,
    first_name: str,
    last_name: str | None,
) -> str:
    """Create a short-lived token carrying verified provider claims to signup completion

    No user exists yet, so the token is the only thing bridging the verified sign-in and
    the completion step, and its claims are never trusted from the client unsigned

    Args:
        provider_slug: Provider the claims were verified against
        subject: Provider's permanent identifier for the user
        email: Email the provider asserted
        email_verified: Whether the provider asserted the email as verified
        first_name: Best first name the provider's claims offered
        last_name: Optional family name the provider's claims offered

    Returns:
        Encoded JWT for the signup completion step
    """
    issued_at = datetime.now(UTC)

    # The audience segregates this grant from the other token types so jwt.decode rejects, say, an
    # access token presented in its place
    payload = {
        "sub": subject,
        "provider_slug": provider_slug,
        "email": email,
        "email_verified": email_verified,
        "first_name": first_name,
        "last_name": last_name,
        "token_use": OIDC_ONBOARDING_TOKEN_USE,
        "aud": OIDC_ONBOARDING_TOKEN_USE,
        "iat": issued_at,
        "exp": issued_at + timedelta(seconds=OIDC_ONBOARDING_TOKEN_EXPIRE_SECONDS),
        "iss": JWT_ISSUER,
    }
    return jwt.encode(payload, JWT_ACCESS_PRIVATE_KEY, algorithm=JWT_ALGORITHM, headers={"kid": JWT_ACCESS_KID})


@dataclass(frozen=True)
class ProviderLink:
    """The provider identity a confirmation link's account is created for, once its holder signs in with it"""

    provider_slug: str
    subject: str


@dataclass(frozen=True)
class SignupConfirmationClaims:
    """Profile typed at sign-up, carried by the confirmation link's signed token

    A sign-up through a provider also names the identity the account is for. Its link opens no password
    form, since the account is created only when that identity signs in
    """

    email: str
    first_name: str
    last_name: str | None
    tz: str
    base_currency: str
    provider_link: ProviderLink | None = None


def create_signup_confirmation_token(claims: SignupConfirmationClaims) -> str:
    """Create the signed, expiring token an emailed sign-up confirmation link carries

    No account exists until the link is used and a password is chosen, so the token holds the
    profile typed at sign-up and nothing is stored on the server in the meantime

    Args:
        claims: Profile typed at sign-up, including the address the link is sent to

    Returns:
        Encoded JWT for the confirmation page
    """
    issued_at = datetime.now(UTC)

    # The audience segregates this grant from the other token types so jwt.decode rejects, say, an
    # access token presented in its place
    payload = {
        **asdict(claims),
        "token_use": SIGNUP_CONFIRMATION_TOKEN_USE,
        "aud": SIGNUP_CONFIRMATION_TOKEN_USE,
        "iat": issued_at,
        "exp": issued_at + timedelta(seconds=SIGNUP_CONFIRMATION_TOKEN_EXPIRE_SECONDS),
        "iss": JWT_ISSUER,
    }
    return jwt.encode(payload, JWT_ACCESS_PRIVATE_KEY, algorithm=JWT_ALGORITHM, headers={"kid": JWT_ACCESS_KID})


def decode_signup_confirmation_token(confirmation_token: str) -> SignupConfirmationClaims:
    """Return the profile an emailed sign-up confirmation token carries

    Args:
        confirmation_token: Encoded confirmation JWT string from the emailed link

    Returns:
        The profile typed at sign-up

    Raises:
        PyJWTError: The token cannot be decoded or verified, is expired, or is not a confirmation token
    """
    payload = jwt.decode(
        confirmation_token,
        access_verification_key(confirmation_token),
        algorithms=[JWT_ALGORITHM],
        issuer=JWT_ISSUER,
        audience=SIGNUP_CONFIRMATION_TOKEN_USE,
    )
    if payload.get("token_use") != SIGNUP_CONFIRMATION_TOKEN_USE:
        raise jwt.InvalidTokenError("Invalid token use")
    try:
        link = payload.get("provider_link")
        return SignupConfirmationClaims(
            email=payload["email"],
            first_name=payload["first_name"],
            last_name=payload.get("last_name"),
            tz=payload["tz"],
            base_currency=payload["base_currency"],
            provider_link=None if link is None else ProviderLink(link["provider_slug"], link["subject"]),
        )
    except (KeyError, TypeError) as missing:
        raise jwt.InvalidTokenError("Incomplete confirmation token") from missing


def create_oidc_reauth_stepup_token(user_id: uuid.UUID) -> tuple[str, uuid.UUID, datetime]:
    """Create a short-lived token authorizing a sensitive action for a passwordless account

    Issued only after a provider reauth, it bridges that step-up and the request that follows,
    setting a first password or managing providers, so the request proves a fresh re-authentication
    rather than just a live session. Its identifier is what the server records so the proof works once

    Args:
        user_id: Account the reauth verified

    Returns:
        Encoded JWT for the reauth step-up, its identifier and its expiration timestamp
    """
    # The audience segregates this grant from the other token types so jwt.decode rejects, say, an
    # access token presented in its place
    return _create_signed_token(
        user_id,
        expires_in_seconds=OIDC_REAUTH_STEPUP_TOKEN_EXPIRE_SECONDS,
        private_key=JWT_ACCESS_PRIVATE_KEY,
        key_id=JWT_ACCESS_KID,
        token_use=OIDC_REAUTH_STEPUP_TOKEN_USE,
    )


def create_native_handoff_token(
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    code_challenge: str,
) -> tuple[str, uuid.UUID, datetime]:
    """Create the short-lived code a web sign-in hands to the native app that opened it

    The code is bound to the app's PKCE challenge, so only the app holding the matching verifier
    can exchange it, even if the code itself is seen on its way through the browser

    Args:
        user_id: User the web session belongs to
        session_id: Web session the exchange replaces
        code_challenge: The app's base64url SHA-256 PKCE challenge

    Returns:
        Encoded JWT, token identifier, and expiration timestamp
    """
    issued_at = datetime.now(UTC)
    token_id = uuid.uuid4()
    expires_at = issued_at + timedelta(seconds=NATIVE_HANDOFF_TOKEN_EXPIRE_SECONDS)
    payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "jti": str(token_id),
        "code_challenge": code_challenge,
        "token_use": NATIVE_HANDOFF_TOKEN_USE,
        "aud": NATIVE_HANDOFF_TOKEN_USE,
        "iat": issued_at,
        "exp": expires_at,
        "iss": JWT_ISSUER,
    }
    token = jwt.encode(payload, JWT_ACCESS_PRIVATE_KEY, algorithm=JWT_ALGORITHM, headers={"kid": JWT_ACCESS_KID})
    return token, token_id, expires_at


def _create_signed_token(
    user_id: uuid.UUID,
    session_id: uuid.UUID | None = None,
    *,
    expires_in_seconds: int,
    private_key: RSAPrivateKey,
    key_id: str,
    token_use: str,
) -> tuple[str, uuid.UUID, datetime]:
    """Create a signed JWT token with shared auth claims

    Args:
        user_id: User identifier to embed as the token subject
        session_id: Shared session identifier for token-pair operations, omitted for the pre-session challenge
        expires_in_seconds: Number of seconds until the token expires
        private_key: Private key used to sign the token
        key_id: Key identifier added to the JWT headers
        token_use: Token use claim that separates access, refresh, and challenge tokens

    Returns:
        Encoded JWT, token identifier, and expiration timestamp
    """
    issued_at = datetime.now(UTC)
    token_id = uuid.uuid4()
    expires_at = issued_at + timedelta(seconds=expires_in_seconds)

    # The audience mirrors the token use so jwt.decode enforces purpose segregation during signature
    # verification, a second barrier beyond the token_use check should a decoder ever omit it
    payload = {
        "sub": str(user_id),
        "jti": str(token_id),
        "token_use": token_use,
        "aud": token_use,
        "iat": issued_at,
        "exp": expires_at,
        "iss": JWT_ISSUER,
    }

    # The challenge token is issued before a session exists, so it carries no sid
    if session_id is not None:
        payload["sid"] = str(session_id)

    encoded_token = jwt.encode(payload, private_key, algorithm=JWT_ALGORITHM, headers={"kid": key_id})
    token = (encoded_token, token_id, expires_at)
    return token
