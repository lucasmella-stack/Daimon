"""The integration cable: route a request through cre-allucination, then answer.

The decision (which knowledge spore to inject) lives in host-rs behind
`POST /v1/spore/select`; the injection lives in Python's `SporeBackend`. This
module is the wire between them:

    request -> CreAllucinationClient.select (host-rs decides)
            -> SporeRouter loads the chosen spore (or none) into the backend
            -> backend.generate answers
            -> (optionally) CreAllucinationClient.confirm feeds learning back

Both network and model are seam-injected, so the whole flow is unit-testable
without a live host-rs or a GPU.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .backends.base import Backend, BackendResult, ChatMessage

# Re-exported so existing ``from .creallucination import DEFAULT_*`` keep working.
from .http_client import (
    DEFAULT_HOST_RS_URL,
    DEFAULT_TIMEOUT_SECS,
    HostRsJsonClient,
    PostFn,
)

__all__ = [
    "DEFAULT_HOST_RS_URL",
    "DEFAULT_TIMEOUT_SECS",
    "PostFn",
    "SporeDecision",
    "CreAllucinationClient",
    "SporeRouter",
]


@dataclass(frozen=True)
class SporeDecision:
    """cre-allucination's decision for a request, parsed from the endpoint.

    Attributes:
        action: "inject" when a spore should be loaded, "abstain" otherwise.
        spore: Artifact name to inject (e.g. "uv_qwen15b"), or None.
        domain: Human-readable domain of the chosen spore, or None.
        confidence: Posterior probability of the chosen spore in [0, 1].
        entropy: Normalized posterior entropy in [0, 1] (overall uncertainty).
        reason: Why it abstained ("high_entropy" | "low_confidence" | "no_spores").
    """

    action: str
    spore: str | None = None
    domain: str | None = None
    confidence: float | None = None
    entropy: float | None = None
    reason: str | None = None

    @property
    def injects(self) -> bool:
        """Whether this decision calls for loading a spore."""
        return self.action == "inject" and bool(self.spore)

    @classmethod
    def from_response(cls, data: dict) -> SporeDecision:
        """Build a decision from the `/v1/spore/select` JSON body."""
        return cls(
            action=str(data.get("action", "abstain")),
            spore=data.get("spore"),
            domain=data.get("domain"),
            confidence=data.get("confidence"),
            entropy=data.get("entropy"),
            reason=data.get("reason"),
        )


class CreAllucinationClient(HostRsJsonClient):
    """HTTP client for the host-rs cre-allucination endpoints.

    Transport, base-URL handling and the ``post_fn`` test seam come from
    :class:`HostRsJsonClient`.
    """

    def select(self, request: str) -> SporeDecision:
        """Ask which spore (if any) to inject for `request`."""
        data = self._post(f"{self._base_url}/v1/spore/select", {"input": request})
        return SporeDecision.from_response(data)

    def confirm(self, spore_index: int, *, was_correct: bool) -> None:
        """Feed a confirmed routing back so the orchestrator's priors learn."""
        self._post(
            f"{self._base_url}/v1/spore/confirm",
            {"spore_index": spore_index, "was_correct": was_correct},
        )


class SporeRouter:
    """Drives the full request -> decide -> inject -> answer flow.

    Args:
        client: The cre-allucination client (the decision side).
        backend: A `SporeBackend`-like object that can `update_spores` and
            `generate` (the injection side).
        spore_dir: Directory holding the `.spore` artifacts; a spore named
            `uv_qwen15b` resolves to `spore_dir/uv_qwen15b.spore`.
    """

    def __init__(self, client: CreAllucinationClient, backend: Backend, spore_dir: str | Path) -> None:
        self._client = client
        self._backend = backend
        self._spore_dir = Path(spore_dir)
        self._active: str | None = None  # name of the loaded spore
        self._synced = False  # force the first turn to load (sync the backend state)

    def select_and_load(self, request: str) -> SporeDecision:
        """Decide the spore for `request` and load it into the backend.

        Only re-injects when the chosen spore changes — re-decompressing the same
        KV-cache every turn would be wasteful — but always loads on the first turn
        so the backend state matches the decision. On abstain (or a missing
        artifact) the backend is cleared to the base model. Returns the raw
        decision so the caller can report how the turn was routed.
        """
        decision = self._client.select(request)
        target = decision.spore if decision.injects else None
        if not self._synced or target != self._active:
            path = self._resolve_spore(target) if target else None
            self._backend.update_spores([path] if path else [])  # type: ignore[attr-defined]
            self._active = target if path else None
            self._synced = True
        return decision

    def answer(self, request: str) -> BackendResult:
        """Route a single request end to end: decide, load, and generate a reply."""
        self.select_and_load(request)
        return self._backend.generate([ChatMessage(role="user", content=request)])

    def resync(self) -> None:
        """Force the next `select_and_load` to reload the backend's spores.

        Needed after anything mutates the backend's loaded spores behind the
        router's back (e.g. the A/B compare endpoint swapping to base): the
        router's `_active` bookkeeping would otherwise skip the reload and
        leave the wrong spore in place.
        """
        self._active = None
        self._synced = False

    def _resolve_spore(self, name: str) -> Path | None:
        """Map a spore name to its artifact path, or None if it is missing."""
        candidate = self._spore_dir / (name if name.endswith(".spore") else f"{name}.spore")
        return candidate if candidate.exists() else None
