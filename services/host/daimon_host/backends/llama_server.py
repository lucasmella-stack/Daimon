"""Local general-purpose backend: whatever GGUF llama.cpp is serving.

`llama-server` exposes an OpenAI-compatible API on :8000 under the alias it was
launched with (`--alias`), which makes it just another backend for the host.
Production serves Gemma 4 E4B under the `gemma4-e4b` alias (Qwen3-VL-30B-A3B,
`qwen3-vl-30b`, until 16/10/2026); that alias is
the only thing the host needs to know, and `DAIMON_LLM_MODEL` overrides it
without touching code.

The `daimon-x` / `daimon-r` fine-tunes are NOT served by default: they live on
Hugging Face (archived; since 24/11 they are no longer in the download catalog,
`model_catalog.CATALOG`) and have to be downloaded by hand and launched explicitly. Defaulting to them made `/v1/models` and the chat wire
advertise a model that was not loaded.

The spore-backed model (HF runtime) lives in a separate backend.
"""

from __future__ import annotations

import os
import time

from .cloud import OpenAICompatBackend, PostFn, StreamFn

DEFAULT_LLAMA_URL = "http://127.0.0.1:8000/v1"
# The alias llama-server is launched with. llama.cpp serves whatever GGUF was
# loaded regardless of the requested id, so this name only has to be honest:
# it is what the host reports and what the UI shows.
DEFAULT_LLAMA_MODEL = "gemma4-e4b"

# Un MoE de 30B en CPU decodifica a ~10 tok/s y prefillea a ~20 tok/s; la UI
# pide hasta 2048 tokens. Con 120s el backend vencía en turnos normales, el
# pipeline reintentaba, y llama-server seguía generando el pedido abandonado:
# el usuario esperaba 4 minutos para recibir "unsure". El server es local: un
# timeout largo no cuesta nada y un reintento sí.
DEFAULT_LLAMA_TIMEOUT_SECS = 600.0


def chat_slot_body() -> dict | None:
    """Fija el chat a un slot sólo si `DAIMON_LLM_SLOT` lo pide.

    Con los estados KV de los módulos en el slot 1, el chat iba fijo al 0 para que un
    restore no le pisara su caché. Sin estados (5/11), llama-server elige el slot por
    parecido de prompt, que es justo lo que reusa el prefijo del kernel.
    """
    raw = os.environ.get("DAIMON_LLM_SLOT", "").strip()
    if not raw:
        return None
    try:
        return {"id_slot": int(raw)}
    except ValueError:
        return None


def llama_timeout_secs() -> float:
    raw = os.environ.get("DAIMON_LLM_TIMEOUT_SECS", "").strip()
    try:
        return float(raw) if raw else DEFAULT_LLAMA_TIMEOUT_SECS
    except ValueError:
        return DEFAULT_LLAMA_TIMEOUT_SECS


class LlamaServerBackend(OpenAICompatBackend):
    """The local llama-server (GGUF) model, reached over its OpenAI API."""

    name = "llama-server"

    def __init__(
        self,
        base_url: str = DEFAULT_LLAMA_URL,
        model: str = DEFAULT_LLAMA_MODEL,
        *,
        timeout: float | None = None,
        post_fn: PostFn | None = None,
        stream_fn: StreamFn | None = None,
    ) -> None:
        super().__init__(
            base_url,
            model,
            api_key=None,
            timeout=llama_timeout_secs() if timeout is None else timeout,
            extra_body=chat_slot_body(),
            post_fn=post_fn,
            stream_fn=stream_fn,
        )
        self._vision: bool | None = None
        self._served: dict | None = None
        self._served_until = 0.0

    @property
    def supports_vision(self) -> bool:
        """True si llama-server está sirviendo el modelo con proyector multimodal.

        Se consulta `/v1/models` UNA vez y se cachea: el server no cambia de
        modelo sin reiniciar (quien lo reinicia con otro modelo llama a
        `forget`). Sin red o con respuesta rara asume False, que es el lado
        seguro — el chat degrada al aviso honesto en vez de mandarle una
        imagen a un modelo ciego.

        `DAIMON_LLM_VISION=1|0` fuerza el valor y saltea la sonda.
        """
        forced = os.environ.get("DAIMON_LLM_VISION", "").strip().lower()
        if forced in ("1", "true", "yes"):
            return True
        if forced in ("0", "false", "no"):
            return False
        if self._vision is None:
            self._vision = self._probe_vision()
        return self._vision

    def forget(self) -> None:
        """Olvida lo que sabía del modelo servido: lo llama quien reinicia el `llm` con otro GGUF."""
        self._vision = None
        self._served = None
        self._served_until = 0.0

    def served_status(self) -> dict:
        """Qué modelo está sirviendo llama-server de verdad, por su alias.

        llama.cpp contesta con el GGUF que tiene cargado, se pida el id que se
        pida: `model_id` es sólo lo que se le manda. Para nombrar el modelo en
        el selector (Qwen, Gemma…) hay que preguntárselo al server. Se cachea
        5 s porque la salud del host se sondea seguido.
        """
        if self._served is None or time.monotonic() >= self._served_until:
            try:
                models = [m for m in self._fetch_models() if m.get("id")]
                if any("status" in m for m in models):
                    # El enrutador del núcleo lista todos sus presets: listo sólo si el pedido está cargado
                    # (si no estaba instalado, antes decía «listo» con otro modelo; /optimus, 12/11).
                    asked = next((m for m in models if m["id"] == self.model), None)
                    loaded = asked is not None and (asked.get("status") or {}).get("value") == "loaded"
                    served = self.model if loaded else None
                else:
                    served = next((m["id"] for m in models), None)
                self._served = {"ready": served is not None, "served": served}
            except Exception:  # noqa: BLE001 — caído o cargando: no listo, sin nombre
                self._served = {"ready": False, "served": None}
            self._served_until = time.monotonic() + 5
        return self._served

    def _fetch_models(self) -> list[dict]:
        import json
        import urllib.request

        with urllib.request.urlopen(f"{self.base_url.rstrip('/')}/models", timeout=1) as resp:
            data = json.loads(resp.read())
        return data.get("data") or data.get("models") or []

    def _probe_vision(self) -> bool:
        try:
            import json
            import urllib.request

            url = f"{self.base_url.rstrip('/')}/models"
            with urllib.request.urlopen(url, timeout=3) as resp:
                data = json.loads(resp.read())
            for entry in data.get("models") or data.get("data") or []:
                caps = entry.get("capabilities") or []
                if "multimodal" in caps or "vision" in caps:
                    return True
            return False
        except Exception:  # noqa: BLE001 — sin sonda se asume ciego, que es seguro
            return False


def build_general_backend() -> LlamaServerBackend | None:
    """Build the general (llama-server) backend from env, or None if unset.

    Env:
        DAIMON_LLM_BASE_URL: llama-server OpenAI base (default :8000/v1).
        DAIMON_LLM_MODEL: model alias served by llama-server.
        DAIMON_LLM_TIMEOUT_SECS: per-request timeout (default 600).
        DAIMON_LLM_SLOT: pin chat requests to this llama-server slot (see
            `chat_slot_body`; unset, llama-server picks the slot by prompt similarity).
    """
    base = os.environ.get("DAIMON_LLM_BASE_URL")
    if not base:
        return None
    model = os.environ.get("DAIMON_LLM_MODEL", DEFAULT_LLAMA_MODEL)
    return LlamaServerBackend(base, model)
