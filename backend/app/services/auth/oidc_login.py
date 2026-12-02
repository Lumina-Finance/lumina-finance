"""OIDC sign-in orchestration and account resolution service"""

import re
import secrets
import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta

import jwt
from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.sql import func as sa_func

from app.account_creation_hook import AccountCreation, notify_account_creation
from app.config.oidc import (
    OIDC_AUTHORIZATION_REQUEST_EXPIRE_SECONDS,
    OIDC_REAUTH_MAX_AGE_SECONDS,
    OIDC_REQUIRE_VERIFIED_EMAIL,
    OIDC_RESPONSE_MODE_FORM_POST,
    SignInProvider,
)
from app.config.runtime import APP_URL
from app.database import current_user_id_ctx
from app.encryption import decrypt, encrypt
from app.models.auth import AuthIdentity
from app.models.base import AuthProvider
from app.models.oidc import OidcAuthorizationRequest, OidcIdentity, OidcProvider
from app.models.user import User
from app.schemas.names import UNSAFE_PERSON_NAME_CHARACTERS
from app.services.auth.account_lockout import get_password_credential
from app.services.auth.oidc_client import (
    build_authorization_url,
    exchange_authorization_code,
    fetch_userinfo,
    generate_pkce_pair,
    get_provider_metadata,
    verify_provider_id_token,
)
from app.services.auth.oidc_providers import client_secret_for, get_enabled_oidc_provider_by_id
from app.services.auth.registration import reject_closed_registration, reject_refused_provider_signup
from app.services.auth.sessions import (
    ProviderGrant,
    delete_other_user_auth_sessions,
    delete_sessions_through_link,
    forget_provider_refresh_token,
    lock_user_for_session_changes,
)
from app.services.auth.sign_in_providers import IS_UNDER_CURRENT_ISSUER, definition_for, identity_can_sign_in
from app.services.auth.signup import INVALID_LINK_DETAIL, reject_missing_base_currency, send_signup_confirmation
from app.services.auth.token_hashing import hash_token
from app.services.auth.tokens import ProviderLink, SignupConfirmationClaims, decode_signup_confirmation_token
from app.services.auth.user_lookup import find_user_id_by_email, fold_email, normalize_typed_spelling
from app.services.auth.webauthn import is_passkey_registered
from app.services.profile_deletion import request_profile_deletion
from app.signup_check_hook import SignupKind, is_signup_allowed
from app.unlink_check_hook import ProviderUnlink, find_unlink_refusal

# The one callback path every provider registers, appended to the public app origin
OIDC_REDIRECT_PATH = "/auth/oidc/callback"

# Where a provider that posts its answer is sent, a backend route since a page can't take a post
OIDC_FORM_REDIRECT_PATH = "/api/auth/oidc/form-callback"

# Machine-readable conflict code the client matches to offer a password sign-in instead
OIDC_EMAIL_CONFLICT_CODE = "email_already_registered"

# A roundtrip only completes within the flow that started it, so a link roundtrip can
# never complete a login and vice versa
OIDC_PURPOSE_LOGIN = "login"
OIDC_PURPOSE_LINK = "link"
OIDC_PURPOSE_REAUTH = "reauth"

# Starts the state of a roundtrip begun from an emailed sign-up link, so the callback page sends the return to
# the sign-in callback even where someone is signed in. The page holds a copy of this marker, and the random
# part never holds a dot. The marker only picks the callback, since the stored purpose and the hash of the whole
# state still decide what completes
OIDC_SIGNUP_STATE_PREFIX = "signup."

# The users and oidc_identities email columns are VARCHAR(254), the longest address RFC 3696 allows
_EMAIL_MAX_LENGTH = 254

_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")

# The width of the organisation column on an identity row
_ORGANISATION_ID_MAX_LENGTH = 255


@dataclass(frozen=True)
class OidcSignIn:
    """A user who signed in through a provider, with the linked sign-in and provider refresh token their session keeps"""

    user: User
    identity_id: uuid.UUID
    provider_grant: ProviderGrant | None = None


@dataclass(frozen=True)
class OidcOnboardingClaims:
    """Verified provider claims carried from a sign-in to the signup completion step"""

    provider_slug: str
    subject: str
    email: str
    email_verified: bool
    first_name: str
    last_name: str | None


def get_oidc_redirect_uri(definition: SignInProvider) -> str:
    """Return the callback URL registered with a provider, the page's or the backend route's that takes a posted answer"""
    path = OIDC_FORM_REDIRECT_PATH if definition.response_mode == OIDC_RESPONSE_MODE_FORM_POST else OIDC_REDIRECT_PATH
    return f"{APP_URL}{path}"


async def delete_expired_oidc_authorization_requests(db: AsyncSession) -> None:
    """Delete every pending sign-in roundtrip whose expiry has passed, for the scheduled cleanup

    Args:
        db: Active database session
    """
    await db.execute(delete(OidcAuthorizationRequest).where(OidcAuthorizationRequest.expires_at < sa_func.now()))


async def begin_oidc_sign_in(db: AsyncSession, provider: OidcProvider, signup_token: str | None = None) -> tuple[str, str]:
    """Start a sign-in roundtrip and return the provider URL and the browser binding secret

    Args:
        db: Active database session
        provider: Enabled provider the user picked
        signup_token: Confirmation token of an emailed provider sign-up link, so the roundtrip creates its account

    Returns:
        The provider's authorization URL and the binding secret the callback must present

    Raises:
        HTTPException: The sign-up token is invalid, expired or not for this provider, or the provider's
            discovery document cannot be fetched
    """
    if signup_token is not None:
        check_signup_token_for(signup_token, provider)

    # The binding secret is handed to the browser as a cookie and its hash is stored, so the
    # callback proves it runs in the same browser that started the flow
    binding_token = secrets.token_urlsafe(32)
    authorization_url = await _begin_authorization(
        db, provider, OIDC_PURPOSE_LOGIN, browser_binding_hash=hash_token(binding_token), signup_token=signup_token
    )
    return authorization_url, binding_token


def check_signup_token_for(signup_token: str, provider: OidcProvider) -> SignupConfirmationClaims:
    """Return the claims of a provider sign-up link made for the provider

    Args:
        signup_token: Confirmation token from the emailed link
        provider: The provider the link is being used with

    Returns:
        The profile the link carries, naming the provider identity it is for

    Raises:
        HTTPException: The token cannot be decoded, is expired, is a password sign-up's, or names another provider
    """
    try:
        claims = decode_signup_confirmation_token(signup_token)
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL) from None
    if claims.provider_link is None or claims.provider_link.provider_slug != provider.slug:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL)
    return claims


async def _begin_authorization(
    db: AsyncSession,
    provider: OidcProvider,
    purpose: str,
    user_id: uuid.UUID | None = None,
    browser_binding_hash: str | None = None,
    prompt: str | None = None,
    max_age: int | None = None,
    signup_token: str | None = None,
) -> str:
    """Store a single-use roundtrip for a purpose and return the provider redirect URL

    Args:
        db: Active database session
        provider: Enabled provider the roundtrip goes to
        purpose: Flow the roundtrip is scoped to
        user_id: Signed-in account a link roundtrip was authorized for
        browser_binding_hash: Hash of the login binding secret, set only for a login roundtrip
        prompt: Optional OpenID prompt forwarded to the provider, "login" asks it to reauthenticate
        max_age: Optional freshness window forwarded to the provider, set for a reauth so the
            returning token must prove authentication within it
        signup_token: Confirmation token of an emailed sign-up link, kept encrypted on a login roundtrip

    Returns:
        The provider's authorization URL bound to the stored roundtrip

    Raises:
        HTTPException: This process has no registered provider for the row, or the provider's discovery
            document cannot be fetched
    """
    definition = definition_for(provider)
    if definition is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown sign-in provider")
    metadata = await get_provider_metadata(definition.issuer)

    state = secrets.token_urlsafe(32)
    if signup_token is not None:
        state = OIDC_SIGNUP_STATE_PREFIX + state
    nonce = secrets.token_urlsafe(32)
    code_verifier, code_challenge = generate_pkce_pair()

    db.add(
        OidcAuthorizationRequest(
            state_hash=hash_token(state),
            nonce=nonce,
            browser_binding_hash=browser_binding_hash,
            code_verifier=code_verifier,
            provider_id=provider.id,
            purpose=purpose,
            user_id=user_id,
            signup_token=encrypt(signup_token) if signup_token is not None else None,
            expires_at=datetime.now(UTC) + timedelta(seconds=OIDC_AUTHORIZATION_REQUEST_EXPIRE_SECONDS),
        )
    )
    await db.commit()

    return build_authorization_url(
        metadata,
        client_id=definition.client_id,
        scopes=definition.scopes,
        redirect_uri=get_oidc_redirect_uri(definition),
        state=state,
        nonce=nonce,
        code_challenge=code_challenge,
        prompt=prompt,
        max_age=max_age,
        response_mode=OIDC_RESPONSE_MODE_FORM_POST if definition.response_mode == OIDC_RESPONSE_MODE_FORM_POST else None,
    )


async def complete_oidc_sign_in(
    db: AsyncSession, code: str, state: str, browser_binding_token: str | None
) -> OidcSignIn | OidcOnboardingClaims:
    """Finish a sign-in roundtrip and resolve which account it belongs to

    The stored roundtrip is consumed and committed before the provider is contacted, so a
    replayed callback finds it already spent. The binding secret is verified first, so a
    stolen state and code cannot complete a login in a browser that never started it
    A roundtrip begun from an emailed sign-up link creates that link's account and nothing else.
    Any other resolves in order: a known provider subject signs in, a provider-verified email
    matching an existing account is refused so it can be linked from settings under step-up
    instead, and any other email onboards a new user. An unverified email is never matched
    against accounts, so the answer is the same whether or not it is registered

    Args:
        db: Active database session
        code: Authorization code the provider sent to the callback
        state: State value the provider echoed back
        browser_binding_token: Secret read from the login binding cookie

    Returns:
        The signed-in user with the linked sign-in used, the account a sign-up link created with its
        new link, or the verified claims the signup completion step needs

    Raises:
        HTTPException: The roundtrip is unknown or expired, the binding secret is missing
            or wrong, the provider rejects the exchange, the token does not verify, the email is
            missing, unverified when verification is required, or verified and already registered,
            or a new user would be onboarded while registration is closed or the sign-up check refuses.
            A sign-up link's roundtrip is also refused as `_create_account_from_link` describes
    """
    request_row = await _consume_authorization_request(db, state, OIDC_PURPOSE_LOGIN)

    # The roundtrip is spent above, so a wrong or missing binding secret fails the login and
    # forces a fresh sign-in rather than letting a stolen state and code through
    expected_binding_hash = request_row.browser_binding_hash
    if expected_binding_hash is None or browser_binding_token is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")
    if not secrets.compare_digest(expected_binding_hash, hash_token(browser_binding_token)):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")

    provider, issuer, claims, organisation_id, refresh_token = await _exchange_and_verify_roundtrip(db, request_row, code)
    subject: str = claims["sub"]

    # The sign-in itself is the provider confirming access, so the session's first check is due a day from now
    provider_grant = ProviderGrant(refresh_token, datetime.now(UTC)) if refresh_token is not None else None

    identity = await _find_identity(db, provider.id, issuer, subject)
    if identity is not None:
        return replace(await _sign_in_identity(db, identity), provider_grant=provider_grant)

    # A roundtrip begun from an emailed sign-up link creates that link's account, and nothing else
    if request_row.signup_token is not None:
        signed_up = await _create_account_from_link(db, decrypt(request_row.signup_token), provider, issuer, claims, organisation_id)
        return replace(signed_up, provider_grant=provider_grant)

    email = _require_provider_email(claims)
    email_verified = _is_email_verified(claims)

    # An email that already belongs to an account is never linked automatically, even when the
    # provider verified it, so a provider sign-in can never join an existing account without the
    # owner explicitly linking it from settings under step-up. The user signs in with their
    # password and links there instead. The detail is structured so the client can offer that
    # password sign-in prefilled with the address. Only a verified email is looked up, since
    # whoever signs in at the provider can type any unverified address, and answering differently
    # for a registered one would let them test which addresses have accounts
    if email_verified:
        existing_user_id = await _find_user_id_by_provider_email(db, claims, email)
        if existing_user_id is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": OIDC_EMAIL_CONFLICT_CODE, "email": email},
            )

    # Everything past here leads to a new account, so a closed instance refuses before the profile form
    reject_closed_registration()

    # Whether an unverified provider email can create an account is a policy the person running the server sets. Some
    # self-hosted providers do not verify email addresses, or report them as verified without
    # checking, so OIDC_REQUIRE_VERIFIED_EMAIL lets the person running the server relax it for those. Existing-account
    # takeover is prevented regardless, since a provider sign-in is never auto-linked by email. With
    # the policy relaxed, an unverified address that is already registered is sent no link when the
    # profile form is submitted, not refused here. The flag is recorded as the provider stated it either way
    if OIDC_REQUIRE_VERIFIED_EMAIL and not email_verified:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Identity provider did not verify the email address",
        )

    # Asked after the email conflict above, so a registered address keeps its own answer
    await reject_refused_provider_signup(email, provider.slug)

    # An address's local part isn't a name, so a provider that posts its answer, and so sends a name when it has
    # one, leaves the first name empty for the person to type when neither the post nor the token had one
    definition = definition_for(provider)
    posts_answer = definition is not None and definition.response_mode == OIDC_RESPONSE_MODE_FORM_POST
    return OidcOnboardingClaims(
        provider_slug=provider.slug,
        subject=subject,
        email=email,
        email_verified=email_verified,
        first_name=request_row.first_name or _derive_first_name(claims, "" if posts_answer else email),
        last_name=request_row.last_name or _derive_last_name(claims),
    )


async def request_oidc_signup(
    db: AsyncSession,
    onboarding: OidcOnboardingClaims,
    first_name: str,
    last_name: str | None,
    tz: str,
    base_currency: str,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Email the address a first-time provider sign-in asserted a link that finishes creating the account

    No account exists yet. The link carries the profile and names the provider identity it is for, and the
    account is created only when that identity signs in again through the link. The send goes through the
    password sign-up's, so it keeps the same cap, the same wait after a failed send and the same silence for
    a registered or refused address

    Args:
        db: Active database session
        onboarding: Verified claims decoded from the onboarding token
        first_name: First name confirmed on the completion form
        last_name: Optional last name confirmed on the completion form
        tz: IANA timezone collected at completion
        base_currency: Base currency collected at completion
        background_tasks: Runs the send once the response is out
        session_factory: Opens the session that releases the cap record of a send that is skipped or fails

    Raises:
        HTTPException: Registration is closed, the provider is gone or the base currency is invalid
    """
    # An onboarding token issued while registration was open outlives a change of setting
    reject_closed_registration()

    # The provider must still be enabled and registered when the link is asked for, not just when onboarding began
    provider = (
        await db.execute(select(OidcProvider).where(OidcProvider.slug == onboarding.provider_slug, OidcProvider.enabled))
    ).scalar_one_or_none()
    if provider is None or definition_for(provider) is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")

    # Asked before any further query, so a slow check holds no database connection while it waits
    allowed = await is_signup_allowed(onboarding.email, SignupKind.PROVIDER, provider.slug)
    await reject_missing_base_currency(db, base_currency)

    claims = SignupConfirmationClaims(
        email=onboarding.email,
        first_name=first_name,
        last_name=last_name,
        tz=tz,
        base_currency=base_currency,
        provider_link=ProviderLink(provider_slug=provider.slug, subject=onboarding.subject),
    )
    await send_signup_confirmation(db, claims, allowed, background_tasks, session_factory, provider_name=provider.display_name)


async def _create_account_from_link(
    db: AsyncSession, signup_token: str, provider: OidcProvider, issuer: str, claims: dict, organisation_id: str | None
) -> OidcSignIn:
    """Create the account an emailed provider sign-up link was sent for, once its provider identity has signed in

    Args:
        db: Active database session
        signup_token: Confirmation token stored on the roundtrip
        provider: Provider the roundtrip went to
        issuer: Issuer the returning identity's token was verified against
        claims: Verified claims of the returning identity
        organisation_id: Organisation the verified token placed the identity in

    Returns:
        The newly created user with the link made for the account

    Raises:
        HTTPException: The link is invalid, expired or for another provider, the identity is another account of
            the provider, its address differs from the link's or is unverified when verification is required,
            registration is closed, the sign-up check refuses, or the address was registered meanwhile
    """
    # The check refuses a token that names no provider identity, so the link is always there
    link_claims = check_signup_token_for(signup_token, provider)
    link = link_claims.provider_link
    if link.subject != claims["sub"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"This link is for another {provider.display_name} account. Please continue with the account you signed up with",
        )

    email = _require_provider_email(claims)
    if fold_email(email) != fold_email(link_claims.email):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="The identity provider's email address must match the email address you signed up with",
        )
    email_verified = _is_email_verified(claims)

    # A link sent while registration was open outlives a change of setting
    reject_closed_registration()
    if OIDC_REQUIRE_VERIFIED_EMAIL and not email_verified:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Identity provider did not verify the email address",
        )
    await reject_refused_provider_signup(email, provider.slug)
    await reject_missing_base_currency(db, link_claims.base_currency)

    user_id = uuid.uuid4()

    # The checks above ran before any identity existed, so close that transaction and adopt the new
    # user id, so the inserts below run on a connection stamped for the self-only users policy
    current_user_id_ctx.set(user_id)
    await db.commit()

    # An address registered since the link was sent is refused as a link used twice is
    if await find_user_id_by_email(db, link_claims.email) is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL)

    user = User(
        id=user_id,
        email=link_claims.email,
        first_name=link_claims.first_name,
        last_name=link_claims.last_name,
        tz=link_claims.tz,
        base_currency=link_claims.base_currency,
    )
    db.add(user)

    # A parallel use of the same link can claim the email or provider subject first, so the unique
    # indexes turn that race into the same refusal as a link used twice. The user is flushed first so
    # its row exists before the identity rows that reference it
    try:
        await db.flush()
        db.add(_build_oidc_auth_identity(user.id, email_verified))
        identity = OidcIdentity(
            user_id=user.id,
            provider_id=provider.id,
            issuer=issuer,
            subject=link.subject,
            email=email,
            organisation_id=organisation_id,
            last_login_at=datetime.now(UTC),
        )
        db.add(identity)
        await db.commit()
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=INVALID_LINK_DETAIL) from error

    notify_account_creation(AccountCreation(user_id=user_id, email=link_claims.email))
    await db.refresh(user)
    return OidcSignIn(user=user, identity_id=identity.id)


async def begin_oidc_link(db: AsyncSession, user: User, provider: OidcProvider) -> str:
    """Start a roundtrip that links a provider to a signed-in account

    The caller has already verified step-up, so the stored roundtrip carries the account
    it was authorized for and only that account can complete it

    Args:
        db: Active database session
        user: Authenticated user linking the provider
        provider: Enabled provider being linked

    Returns:
        The provider's authorization URL bound to a stored single-use link roundtrip

    Raises:
        HTTPException: The provider's discovery document cannot be fetched
    """
    return await _begin_authorization(db, provider, OIDC_PURPOSE_LINK, user_id=user.id)


async def _exchange_and_verify_roundtrip(
    db: AsyncSession, request_row: OidcAuthorizationRequest, code: str, max_age: int | None = None
) -> tuple[OidcProvider, str, dict, str | None, str | None]:
    """Exchange the code for a token and return the roundtrip's provider with the verified claims

    A provider that keeps the email out of the ID token supplies it at the userinfo endpoint, so
    userinfo is fetched to fill a missing email since it identifies the account across every flow

    Args:
        db: Active database session
        request_row: Consumed roundtrip naming the provider and carrying the nonce and verifier
        code: Authorization code the provider sent to the callback
        max_age: Freshness window enforced on the token, set only for a reauth roundtrip

    Returns:
        The enabled provider, the issuer the token was verified against, the verified ID token claims with the
        email backfilled from userinfo when the token omitted it, the organisation the token itself placed
        the user in, and the refresh token the provider issued when it checks access daily, otherwise None

    Raises:
        HTTPException: The provider is gone, disabled or no longer registered in this process, or the
            exchange or token does not verify
    """
    provider = await get_enabled_oidc_provider_by_id(db, request_row.provider_id)
    definition = definition_for(provider) if provider is not None else None
    if provider is None or definition is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")

    metadata = await get_provider_metadata(definition.issuer)
    token_response = await exchange_authorization_code(
        metadata,
        client_id=definition.client_id,
        client_secret=await client_secret_for(provider, definition),
        code=code,
        code_verifier=request_row.code_verifier,
        redirect_uri=get_oidc_redirect_uri(definition),
    )
    claims = await verify_provider_id_token(token_response["id_token"], metadata, definition.client_id, request_row.nonce, max_age=max_age)

    # Read before userinfo is merged in, so only the signed token can place a user in an organisation
    organisation_id = organisation_id_from(claims, definition)

    access_token = token_response.get("access_token")
    if not claims.get("email") and access_token:
        userinfo_claims = await fetch_userinfo(metadata, access_token, claims["sub"])
        claims = {**userinfo_claims, **claims}

    # Kept only where the session will use it, since it is a credential that acts for the person at the provider
    refresh_token = token_response.get("refresh_token") if definition.checks_access_daily else None
    if not isinstance(refresh_token, str) or not refresh_token:
        refresh_token = None
    return provider, definition.issuer, claims, organisation_id, refresh_token


def organisation_id_from(claims: dict, definition: SignInProvider) -> str | None:
    """Return the organisation a verified ID token places the user in, or None

    Args:
        claims: Verified ID token claims, never userinfo
        definition: The provider's registered definition, naming the claim

    Returns:
        The claim's text, trimmed, when the provider names a claim and the token has non-empty text of at
        most the column's length in it
    """
    if definition.organisation_claim is None:
        return None
    value = claims.get(definition.organisation_claim)
    if not isinstance(value, str):
        return None
    organisation_id = value.strip()
    return organisation_id if 0 < len(organisation_id) <= _ORGANISATION_ID_MAX_LENGTH else None


async def is_oidc_provider_linked(db: AsyncSession, user: User, provider_id: uuid.UUID) -> bool:
    """Return whether the user has a linked identity at the given provider under its current issuer

    Args:
        db: Active database session
        user: Authenticated user
        provider_id: Provider being checked

    Returns:
        Whether the account can re-authenticate through this provider
    """
    linked_query = (
        select(OidcIdentity.id)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(OidcIdentity.user_id == user.id, OidcIdentity.provider_id == provider_id, IS_UNDER_CURRENT_ISSUER)
    )
    return (await db.execute(linked_query)).first() is not None


async def begin_oidc_reauth(db: AsyncSession, user: User, provider: OidcProvider) -> str:
    """Start a roundtrip that re-verifies a signed-in account through one of its linked providers

    This is the step-up an account with no password uses to authorize a sensitive provider action,
    such as setting a first password or managing linked providers. The provider is asked to
    reauthenticate through prompt=login, and the returning token's auth_time is checked against a
    freshness window so a silently reused provider session cannot stand in

    Args:
        db: Active database session
        user: Authenticated user re-verifying their identity
        provider: A provider the user has already linked

    Returns:
        The provider's authorization URL bound to a stored single-use reauth roundtrip

    Raises:
        HTTPException: The provider's discovery document cannot be fetched
    """
    return await _begin_authorization(db, provider, OIDC_PURPOSE_REAUTH, user_id=user.id, prompt="login", max_age=OIDC_REAUTH_MAX_AGE_SECONDS)


async def complete_oidc_reauth(db: AsyncSession, user: User, code: str, state: str) -> None:
    """Finish a reauth roundtrip, confirming the account re-authenticated as itself

    The returning subject must already be linked to this account, so re-authenticating as a
    different identity at the provider cannot pass the step-up

    Args:
        db: Active database session
        user: Authenticated user completing the reauth they started
        code: Authorization code the provider sent to the callback
        state: State value the provider echoed back

    Raises:
        HTTPException: The roundtrip is unknown, expired, or belongs to another account, the
            exchange or token does not verify, or the identity is not linked to this account
    """
    request_row = await _consume_authorization_request(db, state, OIDC_PURPOSE_REAUTH)

    if request_row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")

    provider, issuer, claims, _, _ = await _exchange_and_verify_roundtrip(db, request_row, code, max_age=OIDC_REAUTH_MAX_AGE_SECONDS)

    # The step-up only holds if the account re-authenticated as an identity it already owns, so a
    # different subject at the same provider cannot stand in for the account
    identity = await _find_identity(db, provider.id, issuer, claims["sub"])
    if identity is None or identity.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")


async def complete_oidc_link(db: AsyncSession, user: User, code: str, state: str) -> tuple[OidcIdentity, OidcProvider]:
    """Finish a link roundtrip and attach the verified provider subject to the account

    Args:
        db: Active database session
        user: Authenticated user completing the link they authorized
        code: Authorization code the provider sent to the callback
        state: State value the provider echoed back

    Returns:
        The new identity and its provider

    Raises:
        HTTPException: The roundtrip is unknown, expired, or belongs to another account,
            the exchange or token does not verify, the provider's email differs from the
            account's, or the subject is already linked
    """
    request_row = await _consume_authorization_request(db, state, OIDC_PURPOSE_LINK)

    # The roundtrip was authorized by a step-up for one account, so no other session may
    # complete it even with a valid state and code
    if request_row.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")

    provider, issuer, claims, organisation_id, _ = await _exchange_and_verify_roundtrip(db, request_row, code)
    subject: str = claims["sub"]

    email = _require_provider_email(claims)

    # A provider identity can only be linked to the account with the same address. Letter case is
    # ignored, since providers differ in how they cased the address the user registered with.
    # Checked before the subject lookup so a mismatch reveals nothing about which accounts a subject
    # is linked to. An account created from a provider before addresses were normalised may hold the
    # spelling the provider sent, so that one matches too
    if fold_email(user.email) not in {fold_email(email), fold_email(claims["email"])}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="The identity provider's email address must match your account's email address",
        )

    existing_identity = await _find_identity(db, provider.id, issuer, subject)
    if existing_identity is not None:
        detail = (
            "Provider already linked to this account" if existing_identity.user_id == user.id else "Sign-in already linked to another account"
        )
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)

    # A first link also records OIDC as an auth provider for the account, once across all providers
    # The lookup runs before the identity is added so the identity insert is deferred to the commit,
    # where a parallel link of the same subject is caught as a conflict rather than autoflushing early
    auth_identity_query = select(AuthIdentity).where(AuthIdentity.user_id == user.id, AuthIdentity.auth_provider == AuthProvider.OIDC)
    is_first_oidc_link = (await db.execute(auth_identity_query)).scalar_one_or_none() is None

    identity = OidcIdentity(
        user_id=user.id,
        provider_id=provider.id,
        issuer=issuer,
        subject=subject,
        email=email,
        organisation_id=organisation_id,
    )
    db.add(identity)
    if is_first_oidc_link:
        db.add(_build_oidc_auth_identity(user.id, email_verified=_is_email_verified(claims)))

    # A parallel link of the same provider subject can insert first, so the unique constraint turns
    # that race into a conflict rather than an unhandled error
    try:
        await db.commit()
    except IntegrityError as error:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Sign-in already linked to another account") from error

    await db.refresh(identity)
    return identity, provider


async def list_oidc_identities(db: AsyncSession, user: User) -> list[tuple[OidcIdentity, OidcProvider]]:
    """Return the account's linked identities under their providers' current issuers, with the providers, oldest link first

    Args:
        db: Active database session
        user: Authenticated user whose links are listed

    Returns:
        Identity and provider pairs for the settings list
    """
    identities_query = (
        select(OidcIdentity, OidcProvider)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(OidcIdentity.user_id == user.id, IS_UNDER_CURRENT_ISSUER)
        .order_by(OidcIdentity.created_at)
    )

    # List the linked providers the settings page manages
    result = await db.execute(identities_query)
    return list(result.tuples().all())


async def _find_removable_identity(db: AsyncSession, user: User, identity_id: uuid.UUID) -> tuple[OidcIdentity, int]:
    """Return the user's linked identity and how many other links the account has, refusing to strand the account

    The query always reads the row, since a recheck after the unlink check was asked must see a link removed
    meanwhile

    Args:
        db: Active database session
        user: Authenticated user removing the link
        identity_id: Identity row being removed

    Returns:
        The identity row and the number of the account's other links, those that can't sign in included

    Raises:
        HTTPException: The identity is not the user's, or removing it would leave the account with no way to sign in
    """
    identity = (await db.execute(select(OidcIdentity).where(OidcIdentity.id == identity_id))).scalar_one_or_none()
    if identity is None or identity.user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked sign-in not found")

    # The account must keep at least one way to sign in, otherwise this unlink is a lockout
    other_identity_count, has_another_way_in = await _other_ways_in(db, user.id, identity_id)
    if not has_another_way_in:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Set a password before removing the only way to sign in",
        )
    return identity, other_identity_count


async def _other_ways_in(db: AsyncSession, user_id: uuid.UUID, identity_id: uuid.UUID) -> tuple[int, bool]:
    """Return how many other links the account has, those that can't sign in included, and whether it has a way in besides this link

    A password, a passkey or another link that can sign in is a way in. A link that can't sign in isn't
    """
    other_identities_query = (
        select(sa_func.count(), sa_func.count().filter(identity_can_sign_in()))
        .select_from(OidcIdentity)
        .join(OidcProvider, OidcIdentity.provider_id == OidcProvider.id)
        .where(OidcIdentity.user_id == user_id, OidcIdentity.id != identity_id)
    )
    other_identity_count, other_signing_in_count = (await db.execute(other_identities_query)).one()
    has_another_way_in = (
        other_signing_in_count > 0 or await get_password_credential(db, user_id) is not None or await is_passkey_registered(db, user_id)
    )
    return other_identity_count, has_another_way_in


async def _delete_identity(db: AsyncSession, user_id: uuid.UUID, identity: OidcIdentity, other_identity_count: int) -> None:
    """Delete a linked sign-in, and the record of OIDC as a sign-in method when it was the last link

    A link under an old issuer still counts as another link, since changing the issuer back makes it sign in again
    """
    await db.delete(identity)
    if other_identity_count == 0:
        auth_identity_query = select(AuthIdentity).where(AuthIdentity.user_id == user_id, AuthIdentity.auth_provider == AuthProvider.OIDC)
        auth_identity = (await db.execute(auth_identity_query)).scalar_one_or_none()
        if auth_identity is not None:
            await db.delete(auth_identity)


async def unlink_oidc_identity(db: AsyncSession, user: User, current_session_id: uuid.UUID, identity_id: uuid.UUID) -> None:
    """Remove a linked provider and sign out every other session, refusing to strand the account

    The caller authorizes the removal first. It is refused when no way to sign in would remain:
    no password, no passkey, and no other linked provider. Otherwise the installed unlink check is
    asked, and its refusal stops the removal

    Args:
        db: Active database session
        user: Authenticated user removing the link
        current_session_id: Session that made the request and stays signed in
        identity_id: Identity row being removed

    Raises:
        HTTPException: The identity is not the user's, removing it would leave the account with no
            way to sign in, or the unlink check refuses
        UnlinkCheckFailedError: The unlink check raised, timed out or answered wrongly
    """
    identity, _ = await _find_removable_identity(db, user, identity_id)
    provider_slug = (await db.get(OidcProvider, identity.provider_id)).slug

    # The check may ask an outside service, so it is asked with the transaction ended and nothing held, as the
    # sign-in check is. Only once the app's own rule allows the unlink, so the check's refusal adds to that
    # rule and never replaces it. A check that fails ends the request as a server fault, removing nothing
    await db.commit()
    refusal = await find_unlink_refusal(ProviderUnlink(user_id=user.id, provider=provider_slug))
    if refusal is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=refusal.reason)

    # Links may have changed while the check was asked, so the rule is applied again under the user's row,
    # which every flow ending sessions takes first
    await lock_user_for_session_changes(db, user.id)
    identity, other_identity_count = await _find_removable_identity(db, user, identity_id)

    # The session removing the link stays signed in, and drops the provider's refresh token it can no longer use.
    # This runs before the delete. The delete clears the session's link, and with it the way to tell which session
    # signed in through this one
    await forget_provider_refresh_token(db, current_session_id, identity_id)
    await _delete_identity(db, user.id, identity, other_identity_count)

    # A device that signed in through the removed provider must not stay signed in
    await delete_other_user_auth_sessions(db, user.id, current_session_id)
    await db.commit()


async def end_withdrawn_access(
    db: AsyncSession,
    user_id: uuid.UUID,
    identity_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Act on a provider withdrawing a person's access, as one unit of work under the user's row

    An account with a password, a passkey or another link that can sign in loses only the withdrawn link and
    the sessions that signed in through it. The provider already withdrew the access, so the unlink check isn't
    asked. An account whose only way in was that link goes through the same deletion its owner's Delete profile
    starts, waiting the time set for every deletion, none by default. A profile already marked keeps its due
    time. Deciding and acting under one lock means two devices refused at once, or the person's own Delete
    profile, never mark the profile twice

    Args:
        db: Active database session, acting as the user
        user_id: User whose link the provider withdrew
        identity_id: The withdrawn link
        background_tasks: Runs the deletion, or the email of its date, once the answer is out
        session_factory: Opens the sessions the deletion runs in
    """
    await lock_user_for_session_changes(db, user_id)
    user = await db.get(User, user_id, populate_existing=True)
    other_identity_count, has_another_way_in = await _other_ways_in(db, user_id, identity_id)
    # The link is read again under the lock, since the person may have removed it meanwhile
    identity = await db.get(OidcIdentity, identity_id, populate_existing=True)
    if user is None or user.deletion_requested_at is not None:
        await db.commit()
    elif has_another_way_in:
        if identity is not None:
            await delete_sessions_through_link(db, user_id, identity_id)
            await _delete_identity(db, user_id, identity, other_identity_count)
        await db.commit()
    else:
        await request_profile_deletion(db, user, background_tasks, session_factory)


async def _consume_authorization_request(db: AsyncSession, state: str, purpose: str) -> OidcAuthorizationRequest:
    """Spend the stored roundtrip a callback names and return it

    Args:
        db: Active database session
        state: State value the provider echoed back
        purpose: Flow the roundtrip must be scoped to

    Returns:
        The consumed roundtrip row

    Raises:
        HTTPException: No live roundtrip matches the state and purpose
    """
    claim_query = (
        delete(OidcAuthorizationRequest)
        .where(
            OidcAuthorizationRequest.state_hash == hash_token(state),
            OidcAuthorizationRequest.purpose == purpose,
            OidcAuthorizationRequest.expires_at > sa_func.now(),
        )
        .returning(OidcAuthorizationRequest)
    )

    # Delete and commit before contacting the provider so single use holds even when a
    # later step fails, forcing a fresh roundtrip instead of a replay
    result = await db.execute(claim_query)
    request_row = result.scalar_one_or_none()
    await db.commit()

    if request_row is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")
    return request_row


async def _find_identity(db: AsyncSession, provider_id: uuid.UUID, issuer: str, subject: str) -> OidcIdentity | None:
    """Return the identity a provider subject is linked to under the issuer, when one exists

    The issuer is the one the token was verified against, never the stored provider row's, so the match
    always agrees with the verification

    Args:
        db: Active database session
        provider_id: Provider the subject belongs to
        issuer: Issuer the ID token was verified against
        subject: Subject claim from the verified ID token

    Returns:
        The matching identity row when the subject has signed in before under this issuer
    """
    identity_query = select(OidcIdentity).where(
        OidcIdentity.provider_id == provider_id, OidcIdentity.issuer == issuer, OidcIdentity.subject == subject
    )

    # Look up the returning sign-in by issuer and subject, since a provider keeps a subject unique only within its issuer
    result = await db.execute(identity_query)
    return result.scalar_one_or_none()


async def _sign_in_identity(db: AsyncSession, identity: OidcIdentity) -> OidcSignIn:
    """Sign in the user a linked identity belongs to

    Args:
        db: Active database session
        identity: Linked identity that matched the verified token

    Returns:
        The authenticated user and the identity they signed in through

    Raises:
        HTTPException: The linked user no longer exists
    """
    identity.last_login_at = datetime.now(UTC)

    # The lookups above ran before any identity existed, so adopt the resolved user and
    # reopen the transaction, so loading the user re-stamps it for the self-only users policy
    current_user_id_ctx.set(identity.user_id)
    await db.commit()

    user = await db.get(User, identity.user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Single sign-on failed")
    return OidcSignIn(user=user, identity_id=identity.id)


def _build_oidc_auth_identity(user_id: uuid.UUID, email_verified: bool) -> AuthIdentity:
    """Return the OIDC auth identity row recording how this account can authenticate

    Args:
        user_id: Account the identity belongs to
        email_verified: Whether the provider asserted the email as verified

    Returns:
        The unsaved auth identity row
    """
    return AuthIdentity(
        user_id=user_id,
        auth_provider=AuthProvider.OIDC,
        email_verified=email_verified,
        email_verified_at=datetime.now(UTC) if email_verified else None,
    )


def _is_email_verified(claims: dict) -> bool:
    """Return whether the provider asserted the email as verified, as a boolean or as the text "true", which some providers send"""
    value = claims.get("email_verified")
    return value is True or value == "true"


def _require_provider_email(claims: dict) -> str:
    """Return the email a provider asserted, refusing a sign-in that carries none

    The email identifies the account for support and the settings list, and every flow that resolves
    or creates one needs it, so a provider that supplies none cannot sign in, onboard, or link

    Args:
        claims: Verified and userinfo claims merged together

    Returns:
        The asserted email address, spelled as a typed one is so that both meet as one account

    Raises:
        HTTPException: The provider supplied no email address it can store
    """
    # A claim that isn't text, holds a control character the database can't store or compare, or is
    # longer than an address column holds can't name an account, so it counts as no email at all
    email = claims.get("email")
    normalized = None
    if isinstance(email, str) and email.strip() and not _CONTROL_CHARACTERS.search(email.strip()):
        normalized = normalize_typed_spelling(email)
    if normalized is None or len(normalized) > _EMAIL_MAX_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Identity provider did not supply an email address",
        )
    return normalized


async def _find_user_id_by_provider_email(db: AsyncSession, claims: dict, email: str) -> uuid.UUID | None:
    """Return the id of the user holding a provider's address, in either spelling

    Accounts made from a provider before its addresses were normalised hold the address as the
    provider sent it, and are not rewritten, so that spelling is tried when the normalised one finds
    nobody

    Args:
        db: Active database session
        claims: Verified and userinfo claims merged together
        email: The address after `_require_provider_email`

    Returns:
        The matching user id when one exists
    """
    user_id = await find_user_id_by_email(db, email)
    if user_id is None and claims["email"] != email:
        user_id = await find_user_id_by_email(db, claims["email"])
    return user_id


def _offered_name(value: object) -> str | None:
    """Return a claim's name trimmed for the completion form, or None for one that isn't text or that the form refuses

    A direction mark is invisible on the form, so a name holding one would be refused with nothing the
    person can see to fix
    """
    if not isinstance(value, str) or UNSAFE_PERSON_NAME_CHARACTERS.search(value):
        return None
    return value.strip() or None


def _derive_first_name(claims: dict, email: str) -> str:
    """Return the best first name the provider's claims offer for the completion form

    Args:
        claims: Verified and userinfo claims merged together
        email: Email the provider asserted

    Returns:
        The first the form accepts of the given name, the full name's first word and the email's local
        part, or an empty name when the form accepts none
    """
    full_name = _offered_name(claims.get("name"))
    candidates = (
        _offered_name(claims.get("given_name")),
        full_name.split()[0] if full_name else None,
        _offered_name(email.split("@")[0]),
    )
    return next((name for name in candidates if name), "")


def _derive_last_name(claims: dict) -> str | None:
    """Return the family name the provider's claims offer for the completion form, ignoring one the form refuses"""
    return _offered_name(claims.get("family_name"))
