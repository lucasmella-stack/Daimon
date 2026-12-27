"""Persistent local accounts: the `/api/auth/*` bootstrap routes.

The store (SQLite accounts/sessions) lives in :mod:`auth_store` and the GitHub
device-flow client in :mod:`auth_github`; this module is only the HTTP surface —
request models, input normalization, and the router.

Estas rutas están EXENTAS del API key compartido (auth_middleware._EXEMPT_PREFIXES),
y tienen que estarlo: son el arranque de sesión, el cliente todavía no tiene con
qué autenticarse. Es el mismo exento que aplica host-rs en auth.rs.
"""

from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException
from fastapi import Request as FastAPIRequest
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .auth_github import (
    GithubClient,
    GithubDeviceClient,
    GithubServiceError,
    github_client_id,
    read_github_id,
    read_int,
    read_string,
    verified_email,
)
from .auth_store import AuthStore, AuthStoreConflict, AuthUser, session_duration_days

EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
USERNAME_PATTERN = re.compile(r"^[a-zA-Z0-9._-]{3,32}$")

# Re-exportados: `server.py` y los tests importan estos nombres desde acá desde
# antes del split, y no hay razón para romperlos.
__all__ = [
    "AuthStore",
    "AuthStoreConflict",
    "AuthUser",
    "GithubClient",
    "GithubDeviceClient",
    "GithubServiceError",
    "build_auth_router",
]


class EmailRegisterRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=8, max_length=256)
    name: str | None = Field(default=None, max_length=80)


class EmailLoginRequest(BaseModel):
    identifier: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class ProfileUpdateRequest(BaseModel):
    """Lo que se edita en Ajustes → Cuenta. Lo que no viene, no cambia."""

    email: str | None = Field(default=None, min_length=3, max_length=254)
    username: str | None = Field(default=None, min_length=3, max_length=32)
    name: str | None = Field(default=None, max_length=80)
    # Sólo hace falta para cambiar el email.
    current_password: str | None = Field(default=None, max_length=256)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class GithubDevicePollRequest(BaseModel):
    device_code: str = Field(min_length=1, max_length=1024)


def _normalized_email(value: str) -> str:
    email = value.strip().lower()
    if not EMAIL_PATTERN.fullmatch(email):
        raise HTTPException(status_code=422, detail="Ingresá un email válido.")
    return email


def _normalized_username(value: str) -> str:
    username = value.strip().lower()
    if not USERNAME_PATTERN.fullmatch(username):
        raise HTTPException(
            status_code=422,
            detail="El usuario debe tener entre 3 y 32 caracteres: letras, números, punto, guion o guion bajo.",
        )
    return username


def _poll_error(error: str) -> JSONResponse | None:
    """Map GitHub's device-flow error codes to our responses.

    Returns:
        A 202 "keep polling" response for the pending states, or None when the
        error isn't recoverable (the caller raises).

    Raises:
        HTTPException: The flow failed for a reason the user must see.
    """
    if error == "authorization_pending":
        return JSONResponse({"status": "pending", "retryAfter": 5}, status_code=202)
    if error == "slow_down":
        return JSONResponse({"status": "pending", "retryAfter": 10}, status_code=202)
    messages = {
        "access_denied": "Autorización de GitHub cancelada.",
        "expired_token": "El código de GitHub venció. Pedí uno nuevo.",
        "incorrect_device_code": "El código de GitHub no es válido.",
    }
    if error in messages:
        raise HTTPException(status_code=400, detail=messages[error])
    return None


def build_auth_router(
    store: AuthStore | None = None,
    github_client: GithubClient | None = None,
) -> APIRouter:
    """Build the unauthenticated bootstrap routes for the local account service."""
    account_store = store or AuthStore()
    github = github_client or GithubDeviceClient()
    router = APIRouter(prefix="/api/auth", tags=["auth"])

    @router.get("/config")
    def config() -> dict[str, bool]:
        return {"githubEnabled": bool(github_client_id())}

    @router.post("/register")
    def register_with_password(request: EmailRegisterRequest) -> dict[str, object]:
        email = _normalized_email(request.email)
        username = _normalized_username(request.username)
        name = request.name.strip() if request.name and request.name.strip() else None
        try:
            user = account_store.create_password_user(
                email=email,
                username=username,
                password=request.password,
                name=name,
            )
        except AuthStoreConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        token = account_store.create_session(user, duration_days=session_duration_days())
        return {"token": token, "user": user.model_dump()}

    @router.post("/login")
    def login_with_password(request: EmailLoginRequest) -> dict[str, object]:
        identifier = request.identifier.strip().lower()
        if "@" in identifier:
            _normalized_email(identifier)
        else:
            _normalized_username(identifier)
        user = account_store.authenticate_password(identifier=identifier, password=request.password)
        if user is None:
            raise HTTPException(status_code=401, detail="Email, usuario o contraseña incorrectos.")
        token = account_store.create_session(user, duration_days=session_duration_days())
        return {"token": token, "user": user.model_dump()}

    @router.post("/github/device")
    def start_github_device_flow() -> dict[str, object]:
        client_id = github_client_id()
        if not client_id:
            raise HTTPException(status_code=503, detail="GitHub no está configurado en este servidor.")
        try:
            payload = github.request_device_code(client_id)
        except GithubServiceError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        device_code = read_string(payload, "device_code")
        user_code = read_string(payload, "user_code")
        verification_uri = read_string(payload, "verification_uri")
        if not all((device_code, user_code, verification_uri)):
            raise HTTPException(status_code=502, detail="GitHub no devolvió un código de acceso válido.")
        return {
            "deviceCode": device_code,
            "userCode": user_code,
            "verificationUri": verification_uri,
            "expiresIn": read_int(payload, "expires_in", 900),
            "interval": read_int(payload, "interval", 5),
        }

    @router.post("/github/device/poll")
    def poll_github_device_flow(request: GithubDevicePollRequest):
        client_id = github_client_id()
        if not client_id:
            raise HTTPException(status_code=503, detail="GitHub no está configurado en este servidor.")
        try:
            token_payload = github.poll_access_token(client_id, request.device_code)
        except GithubServiceError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        error = read_string(token_payload, "error")
        if error:
            pending = _poll_error(error)
            if pending:
                return pending
            raise HTTPException(status_code=400, detail="No se pudo autorizar GitHub.")
        access_token = read_string(token_payload, "access_token")
        if not access_token:
            raise HTTPException(status_code=502, detail="GitHub no devolvió un token válido.")
        try:
            github_user = github.get_user(access_token)
            github_id = read_github_id(github_user)
            github_login = read_string(github_user, "login")
            email = verified_email(github.get_emails(access_token))
        except GithubServiceError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        if not github_id or not github_login or not email:
            raise HTTPException(
                status_code=400,
                detail="GitHub debe exponer un email verificado para crear tu cuenta Daimon.",
            )
        name = read_string(github_user, "name") or github_login
        user = account_store.upsert_github_user(
            github_id=github_id,
            github_login=github_login,
            email=email.lower(),
            name=name,
        )
        token = account_store.create_session(user, duration_days=session_duration_days())
        return {"token": token, "user": user.model_dump()}

    def session_user(request: FastAPIRequest) -> tuple[AuthUser, str]:
        authorization = request.headers.get("Authorization", "")
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise HTTPException(status_code=401, detail="Sesión requerida.")
        # Usarla la renueva: sólo vence quien deja de abrir Daimon.
        user = account_store.get_session_user(token, renew_days=session_duration_days())
        if user is None:
            raise HTTPException(status_code=401, detail="Sesión vencida o inválida.")
        return user, token

    @router.get("/me")
    def current_user(request: FastAPIRequest) -> dict[str, str | None]:
        return session_user(request)[0].model_dump()

    @router.patch("/me")
    def update_current_user(request: FastAPIRequest, update: ProfileUpdateRequest) -> dict[str, str | None]:
        user, _token = session_user(request)
        name = None
        if update.name is not None:
            name = update.name.strip()
            if not name:
                raise HTTPException(status_code=422, detail="El nombre no puede quedar vacío.")
        try:
            updated = account_store.update_profile(
                user.id,
                email=_normalized_email(update.email) if update.email is not None else None,
                username=_normalized_username(update.username) if update.username is not None else None,
                name=name,
                current_password=update.current_password,
            )
        except AuthStoreConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except PermissionError as exc:
            # 400 y no 401/403: el cliente toma esos como sesión vencida y la cierra.
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return updated.model_dump()

    @router.post("/password", status_code=204)
    def change_password(request: FastAPIRequest, change: PasswordChangeRequest) -> None:
        user, token = session_user(request)
        try:
            account_store.change_password(
                user.id,
                current_password=change.current_password,
                new_password=change.new_password,
                keep_token=token,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router
