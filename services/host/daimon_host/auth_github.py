"""GitHub OAuth device-flow client.

The desktop and Android clients talk to the same host, so a device flow is a
better fit than a browser callback: GitHub authenticates in the user's normal
browser and the original client receives a short-lived Daimon session token.

Dependency-free on purpose (urllib, not httpx): this runs during account
bootstrap, before anything else is guaranteed to be importable.
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from typing import Protocol
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

GITHUB_DEVICE_URL = "https://github.com/login/device/code"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_USER_URL = "https://api.github.com/user"
GITHUB_EMAILS_URL = "https://api.github.com/user/emails"


class GithubServiceError(RuntimeError):
    """A GitHub request could not be completed without exposing credentials."""


class GithubClient(Protocol):
    """Seam so the auth routes can be tested without hitting GitHub."""

    def request_device_code(self, client_id: str) -> Mapping[str, object]: ...

    def poll_access_token(self, client_id: str, device_code: str) -> Mapping[str, object]: ...

    def get_user(self, access_token: str) -> Mapping[str, object]: ...

    def get_emails(self, access_token: str) -> list[Mapping[str, object]]: ...


class GithubDeviceClient:
    """Small dependency-free GitHub client; all responses are JSON only."""

    def request_device_code(self, client_id: str, scope: str = "read:user user:email") -> Mapping[str, object]:
        return self._post_form(GITHUB_DEVICE_URL, {"client_id": client_id, "scope": scope})

    def poll_access_token(self, client_id: str, device_code: str) -> Mapping[str, object]:
        return self._post_form(
            GITHUB_TOKEN_URL,
            {
                "client_id": client_id,
                "device_code": device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
        )

    def get_user(self, access_token: str) -> Mapping[str, object]:
        data = self._get_json(GITHUB_USER_URL, access_token)
        if not isinstance(data, dict):
            raise GithubServiceError("GitHub devolvió un perfil inválido.")
        return data

    def get_emails(self, access_token: str) -> list[Mapping[str, object]]:
        data = self._get_json(GITHUB_EMAILS_URL, access_token)
        if not isinstance(data, list):
            raise GithubServiceError("GitHub devolvió una lista de emails inválida.")
        return [entry for entry in data if isinstance(entry, dict)]

    @staticmethod
    def _post_form(url: str, form: Mapping[str, str]) -> Mapping[str, object]:
        data = urlencode(form).encode("utf-8")
        request = Request(
            url,
            data=data,
            headers={
                "Accept": "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": "Daimon-Local-Auth",
            },
            method="POST",
        )
        response = GithubDeviceClient._open_json(request)
        if not isinstance(response, dict):
            raise GithubServiceError("GitHub devolvió una respuesta inválida.")
        return response

    @staticmethod
    def _get_json(url: str, access_token: str) -> object:
        request = Request(
            url,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {access_token}",
                "User-Agent": "Daimon-Local-Auth",
            },
        )
        return GithubDeviceClient._open_json(request)

    @staticmethod
    def _open_json(request: Request) -> object:
        try:
            with urlopen(request, timeout=12) as response:  # noqa: S310 - fixed GitHub URLs
                return json.loads(response.read().decode("utf-8"))
        except (HTTPError, URLError, OSError, json.JSONDecodeError) as exc:
            raise GithubServiceError("No se pudo comunicar con GitHub.") from exc


def github_client_id() -> str:
    """The configured GitHub OAuth app id, or ``""`` when GitHub login is off."""
    return os.environ.get("DAIMON_GITHUB_CLIENT_ID", "").strip()


def read_string(payload: Mapping[str, object], key: str) -> str | None:
    """Read a non-empty trimmed string field from a GitHub payload."""
    value = payload.get(key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def read_github_id(payload: Mapping[str, object]) -> str | None:
    """GitHub's user id, which the API returns as an int but may send as a str."""
    value = payload.get("id")
    if isinstance(value, int) and value > 0:
        return str(value)
    return read_string(payload, "id")


def read_int(payload: Mapping[str, object], key: str, fallback: int) -> int:
    """Read a positive int field, falling back when absent or malformed."""
    value = payload.get(key)
    return value if isinstance(value, int) and value > 0 else fallback


def verified_email(entries: list[Mapping[str, object]]) -> str | None:
    """Pick the account email: the verified primary, else any verified one.

    Un email sin verificar permitiría reclamar la cuenta de otro, así que si no
    hay ninguno verificado devolvemos None y el registro falla.
    """
    verified = [entry for entry in entries if entry.get("verified") is True and read_string(entry, "email")]
    primary = next((entry for entry in verified if entry.get("primary") is True), None)
    selected = primary or (verified[0] if verified else None)
    return read_string(selected, "email") if selected else None
