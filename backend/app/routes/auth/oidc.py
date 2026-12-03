"""OIDC sign-in and provider linking routes"""

import uuid
from typing import Annotated

import jwt
from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Path, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import current_session_id_ctx, get_db, get_session_factory
from app.dependencies import get_current_user
from app.models.oidc import OidcIdentity, OidcProvider
from app.models.user import User
from app.routes.auth.cookie_helpers import (
    clear_oidc_login_binding_cookie,
    read_oidc_login_binding_cookie,
    read_oidc_reauth_stepup_cookie,
    removing_cookie_on_failure,
    set_oidc_login_binding_cookie,
    set_oidc_reauth_stepup_cookie,
)
from app.routes.auth.token_helpers import (
    authorize_sensitive_action,
    decode_oidc_onboarding_token,
    issue_and_store_tokens,
)
from app.schemas.auth import (
    AuthResponse,
    OidcAuthorizeRequest,
    OidcAuthorizeResponse,
    OidcCallbackRequest,
    OidcIdentitiesResponse,
    OidcIdentitySummary,
    OidcOnboardingResponse,
    OidcProviderInfo,
    OidcProvidersResponse,
    OidcReauthRequest,
    OidcSignupRequest,
    StepUpRequest,
)
from app.schemas.limits import MAX_OIDC_SLUG_LENGTH
from app.services.auth import (
    OidcOnboardingClaims,
    begin_oidc_link,
    begin_oidc_reauth,
    begin_oidc_sign_in,
    complete_oidc_link,
    complete_oidc_reauth,
    complete_oidc_sign_in,
    create_oidc_onboarding_token,
    get_enabled_oidc_provider_by_slug,
    is_oidc_provider_linked,
    list_enabled_oidc_providers,
    list_oidc_identities,
    request_oidc_signup,
    unlink_oidc_identity,
)
from app.services.auth.account_lockout import get_password_credential
from app.services.auth.mfa_challenge import issue_reauth_stepup_proof
from app.services.auth.oidc_form_callback import take_form_callback
from app.services.auth.sign_in_providers import logo_for, logo_url_for
from app.services.profile_deletion import profile_deletion_wait_seconds

router = APIRouter(prefix="/oidc", tags=["auth"])


def _build_identity_summary(identity: OidcIdentity, provider: OidcProvider) -> OidcIdentitySummary:
    """Return the settings-list summary for a linked identity and its provider"""
    return OidcIdentitySummary(
        id=identity.id,
        provider_slug=provider.slug,
        provider_display_name=provider.display_name,
        provider_logo_url=logo_url_for(provider.slug),
        email=identity.email,
        created_at=identity.created_at,
        last_login_at=identity.last_login_at,
    )


@router.get("/providers", response_model=OidcProvidersResponse)
async def list_oidc_providers_route(
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """List the enabled single sign-on providers for the login page

    Args:
        db: Active database session

    Returns:
        The providers whose sign-in buttons the login page offers
    """
    providers = await list_enabled_oidc_providers(db)
    return OidcProvidersResponse(
        providers=[
            OidcProviderInfo(slug=provider.slug, display_name=provider.display_name, logo_url=logo_url_for(provider.slug))
            for provider in providers
        ]
    )


@router.get("/providers/{slug}/logo")
async def get_oidc_provider_logo_route(
    slug: Annotated[str, Path(max_length=MAX_OIDC_SLUG_LENGTH)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Serve the logo of an enabled provider that has one

    The address carries the logo's version, so the answer may be cached for good. The image is sent with
    its type fixed, so a browser never reads it as anything else

    Args:
        slug: Provider whose logo the login page draws
        db: Active database session

    Returns:
        The logo image as held since startup

    Raises:
        HTTPException: The provider is unknown, disabled, not registered here, or has no logo
    """
    provider = await get_enabled_oidc_provider_by_slug(db, slug)
    logo = logo_for(slug) if provider is not None else None
    if logo is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown sign-in provider")
    return Response(
        content=logo.content,
        media_type=logo.media_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/{slug}/authorize", response_model=OidcAuthorizeResponse)
async def authorize_oidc_route(
    slug: Annotated[str, Path(max_length=MAX_OIDC_SLUG_LENGTH)],
    request: Request,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
    data: Annotated[OidcAuthorizeRequest | None, Body()] = None,
):
    """Start a sign-in with the named provider and return the URL to redirect the browser to

    A binding cookie is set alongside, so only the browser that started the flow can
    complete the callback, which is what the OAuth state parameter guards against

    Args:
        slug: Provider picked on the login page
        request: FastAPI request object
        response: FastAPI response object for setting the binding cookie
        db: Active database session
        data: Optional confirmation token of an emailed provider sign-up link, so the roundtrip creates that account

    Returns:
        The provider's authorization URL bound to a stored single-use roundtrip

    Raises:
        HTTPException: The provider is unknown or disabled, the sign-up token is invalid, or discovery fails
    """
    provider = await get_enabled_oidc_provider_by_slug(db, slug)
    if provider is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown sign-in provider")

    authorization_url, binding_token = await begin_oidc_sign_in(db, provider, data.signup_token if data is not None else None)
    set_oidc_login_binding_cookie(request, response, binding_token)
    return OidcAuthorizeResponse(authorization_url=authorization_url)


@router.post("/callback", response_model=AuthResponse | OidcOnboardingResponse)
async def oidc_callback_route(
    data: OidcCallbackRequest,
    request: Request,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
    oidc_login_binding: Annotated[str | None, Depends(read_oidc_login_binding_cookie)] = None,
):
    """Finish a provider sign-in, issuing tokens or the onboarding step for a new user

    A provider sign-in stands in for both factors like a passkey does, since any second
    factor is the provider's to enforce, so a resolved account signs in with no local
    challenge. The provider is identified by the stored roundtrip the state names, which
    is why the route carries no provider slug. The binding cookie proves the callback runs
    in the browser that started the flow, and is cleared once spent

    Args:
        data: Code and state the provider sent to the callback page
        request: FastAPI request object
        response: FastAPI response object for setting the refresh cookie
        db: Active database session
        oidc_login_binding: Binding secret read from the login cookie

    Returns:
        Auth response with tokens, or the onboarding token when profile fields are needed

    Raises:
        HTTPException: The roundtrip, binding, exchange, or token does not verify, the email
            collides with an account it cannot be linked to, or a new user would be onboarded
            while registration is closed or the sign-up check refuses
    """
    # The binding cookie is single-use, so remove it whatever the outcome of this callback, a refused
    # one included
    clear_oidc_login_binding_cookie(request, response)
    with removing_cookie_on_failure(request, clear_oidc_login_binding_cookie):
        result = await complete_oidc_sign_in(db, data.code, data.state, oidc_login_binding)

    if isinstance(result, OidcOnboardingClaims):
        onboarding_token = create_oidc_onboarding_token(
            provider_slug=result.provider_slug,
            subject=result.subject,
            email=result.email,
            email_verified=result.email_verified,
            first_name=result.first_name,
            last_name=result.last_name,
        )
        return OidcOnboardingResponse(
            onboarding_token=onboarding_token,
            email=result.email,
            first_name=result.first_name,
            last_name=result.last_name,
        )

    return await issue_and_store_tokens(
        db, request, response, result.user, oidc_identity_id=result.identity_id, provider_grant=result.provider_grant
    )


@router.post("/form-callback", status_code=status.HTTP_303_SEE_OTHER, response_class=RedirectResponse)
async def oidc_form_callback_route(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Take the answer a provider posts to the redirect and send the browser on to the sign-in page's callback

    A provider that returns its answer by form post can't be redirected to a page. Its answer is read here,
    the name it may send kept on the matching roundtrip, and the browser redirected with the code and state,
    so the page finishes the sign-in as it does for any provider. The redirect is the same whether or not
    the state matches a roundtrip, and no name travels in it

    Args:
        request: FastAPI request object holding the posted form
        db: Active database session

    Returns:
        A redirect to the sign-in page's callback
    """
    return RedirectResponse(await take_form_callback(db, await request.body()), status_code=status.HTTP_303_SEE_OTHER)


@router.post("/signup", status_code=status.HTTP_204_NO_CONTENT)
async def oidc_signup_route(
    data: OidcSignupRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    background_tasks: BackgroundTasks,
    session_factory: Annotated[async_sessionmaker[AsyncSession], Depends(get_session_factory)],
):
    """Email the address a first-time provider sign-in asserted a link to finish creating the account

    The response is 204 whether or not a message goes out, and no account exists until the link is
    opened and the same provider identity signs in again

    Args:
        data: Onboarding token with the profile fields collected at completion
        db: Active database session
        background_tasks: Runs the send once the response is out
        session_factory: Opens the session that releases the send cap after a failed send

    Raises:
        HTTPException: The onboarding token is invalid or expired, registration is closed, the provider is
            gone or the base currency is invalid
    """
    onboarding = _decode_onboarding_claims(data.onboarding_token)
    await request_oidc_signup(
        db,
        onboarding,
        first_name=data.first_name,
        last_name=data.last_name,
        tz=data.tz,
        base_currency=data.base_currency,
        background_tasks=background_tasks,
        session_factory=session_factory,
    )


@router.get("/identities", response_model=OidcIdentitiesResponse)
async def list_oidc_identities_route(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """List the account's linked providers for the security settings

    Args:
        user: Authenticated user resolved from the access token
        db: Active database session

    Returns:
        The linked identities and whether the account has a password for step-up actions
    """
    identity_pairs = await list_oidc_identities(db, user)
    has_password = await get_password_credential(db, user.id) is not None
    return OidcIdentitiesResponse(
        identities=[_build_identity_summary(identity, provider) for identity, provider in identity_pairs],
        has_password=has_password,
        profile_deletion_wait_seconds=profile_deletion_wait_seconds(),
    )


@router.post("/{slug}/link", response_model=OidcAuthorizeResponse)
async def link_oidc_route(
    slug: Annotated[str, Path(max_length=MAX_OIDC_SLUG_LENGTH)],
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    data: StepUpRequest | None = None,
    oidc_reauth_stepup: Annotated[str | None, Depends(read_oidc_reauth_stepup_cookie)] = None,
):
    """Reauthorize, then start linking a provider to the signed-in account

    The step-up runs before the roundtrip is stored, so the browser is never sent to the provider
    until it is authorized. An account with a password steps up with it. A passwordless account
    instead presents the proof from a fresh provider reauth, since it has none

    Args:
        slug: Provider being linked
        request: FastAPI request object
        response: FastAPI response object for clearing a spent proof cookie
        user: Authenticated user resolved from the access token
        db: Active database session
        data: Password and a current factor, for an account that has a password
        oidc_reauth_stepup: Reauth proof cookie, for a passwordless account

    Returns:
        The provider's authorization URL bound to a stored single-use link roundtrip

    Raises:
        HTTPException: The provider is unknown, the step-up fails, or discovery fails
    """
    provider = await get_enabled_oidc_provider_by_slug(db, slug)
    if provider is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown sign-in provider")

    authorization_url = await authorize_sensitive_action(
        db, user, request, response, data, oidc_reauth_stepup, lambda: begin_oidc_link(db, user, provider)
    )
    return OidcAuthorizeResponse(authorization_url=authorization_url)


@router.post("/link/callback", response_model=OidcIdentitySummary)
async def oidc_link_callback_route(
    data: OidcCallbackRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Finish linking a provider to the signed-in account

    Args:
        data: Code and state the provider sent to the callback page
        user: Authenticated user resolved from the access token
        db: Active database session

    Returns:
        The newly linked identity for the settings list

    Raises:
        HTTPException: The roundtrip, exchange, or token does not verify, the roundtrip
            belongs to another account, the provider's email differs from the account's,
            or the subject is already linked
    """
    identity, provider = await complete_oidc_link(db, user, data.code, data.state)
    return _build_identity_summary(identity, provider)


@router.post("/reauth", response_model=OidcAuthorizeResponse)
async def reauth_oidc_route(
    data: OidcReauthRequest,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Start a provider reauth so a passwordless account can authorize a sensitive provider action

    This arms the step-up a passwordless account uses to set a first password or manage its linked
    providers, since it has no password to step up with. The chosen provider must already be linked,
    so the reauth re-proves an identity the account owns

    Args:
        data: The linked provider slug to re-authenticate through
        user: Authenticated user resolved from the access token
        db: Active database session

    Returns:
        The provider's authorization URL bound to a stored single-use reauth roundtrip

    Raises:
        HTTPException: The account already has a password, or the provider is unknown or not linked
    """
    if await get_password_credential(db, user.id) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Account already has a password")

    provider = await get_enabled_oidc_provider_by_slug(db, data.slug)
    if provider is None or not await is_oidc_provider_linked(db, user, provider.id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked sign-in not found")

    authorization_url = await begin_oidc_reauth(db, user, provider)
    return OidcAuthorizeResponse(authorization_url=authorization_url)


@router.post("/reauth/callback", status_code=status.HTTP_204_NO_CONTENT)
async def oidc_reauth_callback_route(
    data: OidcCallbackRequest,
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Finish a provider reauth and hand back a short-lived step-up authorization

    The authorization rides in an httpOnly cookie so the sensitive request that follows, setting a
    password or managing providers, proves a fresh re-authentication rather than just a live session

    Args:
        data: Code and state the provider sent to the callback page
        request: FastAPI request object
        response: FastAPI response object for setting the authorization cookie
        user: Authenticated user resolved from the access token
        db: Active database session

    Raises:
        HTTPException: The roundtrip, exchange, or token does not verify, or the identity is not
            linked to this account
    """
    await complete_oidc_reauth(db, user, data.code, data.state)
    set_oidc_reauth_stepup_cookie(request, response, await issue_reauth_stepup_proof(db, user.id))


@router.post("/identities/{identity_id}/remove", status_code=status.HTTP_204_NO_CONTENT)
async def remove_oidc_identity_route(
    identity_id: uuid.UUID,
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    data: StepUpRequest | None = None,
    oidc_reauth_stepup: Annotated[str | None, Depends(read_oidc_reauth_stepup_cookie)] = None,
):
    """Remove a linked provider after step-up and sign out every other session

    An account with a password steps up with it. A passwordless account instead presents the proof
    from a fresh provider reauth. Removal is refused when it would leave no way to sign in, or when
    the installed unlink check refuses it

    Args:
        identity_id: Identity row being removed
        request: FastAPI request object
        response: FastAPI response object for clearing a spent proof cookie
        user: Authenticated user resolved from the access token
        db: Active database session
        data: Password and a current factor, for an account that has a password
        oidc_reauth_stepup: Reauth proof cookie, for a passwordless account

    Raises:
        HTTPException: The step-up fails, the identity is not the user's, removing it
            would leave the account with no way to sign in, or the unlink check refuses
    """
    # get_current_user has already resolved, so the session id is set for this request
    current_session_id = current_session_id_ctx.get()
    await authorize_sensitive_action(
        db,
        user,
        request,
        response,
        data,
        oidc_reauth_stepup,
        lambda: unlink_oidc_identity(db, user, current_session_id, identity_id),
    )


def _decode_onboarding_claims(onboarding_token: str) -> OidcOnboardingClaims:
    """Return the verified claims an onboarding token carries

    Args:
        onboarding_token: Encoded onboarding JWT from the completion form

    Returns:
        The verified provider claims

    Raises:
        HTTPException: The token cannot be decoded or verified
    """
    try:
        payload = decode_oidc_onboarding_token(onboarding_token)
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired onboarding token") from None

    return OidcOnboardingClaims(
        provider_slug=payload["provider_slug"],
        subject=payload["sub"],
        email=payload["email"],
        email_verified=bool(payload.get("email_verified")),
        first_name=payload.get("first_name") or "",
        last_name=payload.get("last_name"),
    )
