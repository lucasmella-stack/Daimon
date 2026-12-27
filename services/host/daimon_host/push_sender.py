"""FCM (HTTP v1) push sender — the one piece of Daimon that reaches out to a
third-party service, and only for this feature.

Configured via ``DAIMON_FCM_SERVICE_ACCOUNT`` (path to a Firebase service-account
JSON). Unset -> not configured -> every send is a logged no-op, so the rest of
the host runs unaffected until Lucas creates a Firebase project and drops the
JSON in. The OAuth token exchange and the HTTP POST are both seam-injectable so
the message-building and fan-out logic are unit-testable without real creds.
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"

# Seams: (access_token, project_id, message) -> None on success, raises on HTTP
# error; and () -> access_token. Injected in tests to avoid Google + network.
PostFn = Callable[[str, str, dict], None]
TokenFn = Callable[[], str]


@dataclass
class PushResult:
    """Outcome of a fan-out send."""

    sent: int = 0
    # Tokens FCM rejected as unregistered/invalid — the caller can prune them.
    invalid_tokens: list[str] = field(default_factory=list)
    skipped_reason: str | None = None


class PushSender:
    """Sends notifications to registered devices via FCM HTTP v1."""

    def __init__(
        self,
        service_account_path: str | Path | None = None,
        *,
        post_fn: PostFn | None = None,
        token_fn: TokenFn | None = None,
    ) -> None:
        env_path = os.environ.get("DAIMON_FCM_SERVICE_ACCOUNT")
        resolved = service_account_path or env_path
        self._sa_path = Path(resolved) if resolved else None
        self._post_fn = post_fn
        self._token_fn = token_fn
        self._project_id: str | None = None

    def is_configured(self) -> bool:
        """True when a service-account file is present (or seams are injected)."""
        if self._post_fn is not None and self._token_fn is not None:
            return True
        return self._sa_path is not None and self._sa_path.exists()

    def _project(self) -> str:
        if self._project_id is not None:
            return self._project_id
        if self._sa_path is None:
            raise RuntimeError("FCM service account not configured")
        data = json.loads(self._sa_path.read_text(encoding="utf-8"))
        project = data.get("project_id")
        if not isinstance(project, str) or not project:
            raise RuntimeError("service account JSON has no project_id")
        self._project_id = project
        return project

    def _access_token(self) -> str:
        if self._token_fn is not None:
            return self._token_fn()
        # Imported lazily so importing this module never hard-requires google-auth.
        from google.auth.transport.requests import Request  # type: ignore[import-untyped]
        from google.oauth2 import service_account  # type: ignore[import-untyped]

        creds = service_account.Credentials.from_service_account_file(str(self._sa_path), scopes=[FCM_SCOPE])
        creds.refresh(Request())
        return str(creds.token)

    def _post(self, access_token: str, project_id: str, message: dict) -> None:
        if self._post_fn is not None:
            self._post_fn(access_token, project_id, message)
            return
        import httpx

        url = f"https://fcm.googleapis.com/v1/projects/{project_id}/messages:send"
        response = httpx.post(
            url,
            headers={"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"},
            json={"message": message},
            timeout=10.0,
        )
        response.raise_for_status()

    @staticmethod
    def _build_message(token: str, title: str, body: str, data: dict[str, str] | None) -> dict:
        message: dict[str, Any] = {
            "token": token,
            "notification": {"title": title, "body": body},
        }
        if data:
            # FCM data values must be strings.
            message["data"] = {k: str(v) for k, v in data.items()}
        return message

    def send_to_all(
        self,
        tokens: list[str],
        title: str,
        body: str,
        data: dict[str, str] | None = None,
    ) -> PushResult:
        """Fan a notification out to every token. Never raises: a per-token
        failure is recorded (invalid tokens are collected for the caller to
        prune) rather than aborting the whole batch."""
        if not self.is_configured():
            logger.info("push: FCM not configured (DAIMON_FCM_SERVICE_ACCOUNT unset) — skipping")
            return PushResult(skipped_reason="not_configured")
        if not tokens:
            return PushResult(skipped_reason="no_devices")

        try:
            access_token = self._access_token()
            project_id = self._project()
        except Exception:
            logger.error("push: could not obtain FCM access token / project", exc_info=True)
            return PushResult(skipped_reason="auth_failed")

        result = PushResult()
        for token in tokens:
            message = self._build_message(token, title, body, data)
            try:
                self._post(access_token, project_id, message)
                result.sent += 1
            except Exception as exc:
                if _is_unregistered(exc):
                    result.invalid_tokens.append(token)
                logger.warning("push: send failed for one device", exc_info=True)
        return result


def _is_unregistered(exc: Exception) -> bool:
    """FCM returns 404/UNREGISTERED for a stale token — signal the caller to prune it."""
    text = str(exc).lower()
    return "unregistered" in text or "404" in text or "not found" in text
