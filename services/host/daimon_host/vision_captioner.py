"""La visión del modelo local ciego: dos modelos chicos en el procesador le cuentan la imagen.

Cuando el modelo local no ve (Mellum, el de código, o cualquiera sin proyector), una imagen
adjunta se le pasa como texto. Antes había un solo VLM chico y su descripción se quedaba corta
con lo que importa para programar: el texto exacto de un error. Desde el 12/11/2026 son dos,
detrás de un solo llama-server en modo enrutador (`scripts/start-nucleo.sh`, servicio `nucleo`):

- `daimon-ocr` (GLM-OCR 0,9B) copia el texto tal cual. Medido: el error de pytest entero (6/6:
  `KeyError: 'MAIL_VAULT_KEY'`, `vault.py:42`, el nombre de la prueba…) en 16–20 s.
- `daimon-vista` (Qwen3-VL 2B) describe en castellano lo que se ve, en 12–13 s.

Se piden a la vez y el resultado junta las dos cosas. Si uno falla, alcanza con el otro. Si
fallan los dos, `VisionCaptionerError`, y quien llama cae al aviso honesto de que no puede ver la
imagen. Una visión caída nunca rompe el turno del chat.

Van en el procesador, no en la placa: ahí está el modelo de chat o de código, y ningún
codificador de imagen entra al lado (`docs/guides/vision-chica.md`).

Si lo copiado es largo y trae un error, arriba va su tarjeta (`error_card.py`): comando, error,
archivo:línea, prueba y resumen, sacados sin modelo; del texto quedan sólo las líneas alrededor del
error. Lo corto pasa entero: ahí la tarjeta no ayudaba.

Los mismos bytes se miran una sola vez (`_cache`, las últimas 32): reenviar la misma captura o la
pantalla en vivo sin cambios ya no cuesta otros 17–30 s. El shell no reenvía las imágenes del
historial (las guarda como «[imagen]»), así que en un turno común esto no cambia nada.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from .error_card import LONG_TEXT_CHARS, error_card, trim_around_errors
from .local_url import is_local_url

logger = logging.getLogger(__name__)

# Test seam: (url, payload) -> parsed JSON response, bypassing real HTTP.
# Mirrors backends/cloud.py's PostFn/post_fn pattern.
PostFn = Callable[[str, dict], dict]

DESCRIBE_PROMPT = (
    "En dos o tres frases en español: qué se ve en esta imagen (si es una pantalla, qué "
    "aplicación y qué está pasando; si hay un error, cuál)."
)
OCR_PROMPT = "Transcribí exactamente todo el texto visible."

# 8005: el 8001 es de whisper y el 8002 del auxiliar Qwen (DAIMON_LOCAL_TEAM).
DEFAULT_BASE_URL = "http://127.0.0.1:8005"
OCR_MODEL = "daimon-ocr"
DESCRIBE_MODEL = "daimon-vista"
#: Lo que se agrega cuando vienen las dos cosas: la descripción a veces inventa, lo copiado no.
TRUST_NOTE = "(Si la descripción y el texto copiado no coinciden, vale el texto copiado.)"
#: Menos que esto de texto copiado no suma (una foto sin texto devuelve basura corta).
MIN_OCR_CHARS = 8
#: Cuántas imágenes recuerda ya miradas (una conversación rara vez pasa de unas pocas).
CACHE_SIZE = 32


_DECORATION_LINE = re.compile(r"^\s*[=\-_*~#─━═│|+]{4,}\s*$")
# Sólo en las puntas de la línea (`FAILURES =====`, `_____ test_x _____`): en el medio puede ser código
# (`assert s == "-----"`) y ahí no se toca.
_DECORATION_EDGES = re.compile(r"^[=\-_*~─━═]{4,}\s*|\s*[=\-_*~─━═]{4,}$")
_FENCE = re.compile(r"^\s*```[\w+-]*\s*$")


def clean_ocr_text(text: str) -> str:
    """El texto del OCR sin lo que no aporta, para que Mellum lea menos (leer es lo lento en la 1650).

    Saca las líneas que son sólo adorno (`=====`, `-----`) y las tiras de adorno de 4 o más en las
    puntas de una línea (`FAILURES =====` → `FAILURES`); en el medio no se toca, porque puede ser
    código (`assert s == "-----"`), y `__init__` queda porque son 2. También saca las marcas de
    bloque de código que agrega el OCR, los espacios al final, las líneas repetidas seguidas y las
    líneas en blanco de más. La sangría y el texto quedan como estaban: en un error o en código,
    importan.
    """
    lines: list[str] = []
    for raw in text.splitlines():
        if _DECORATION_LINE.match(raw) or _FENCE.match(raw):
            continue
        indent = raw[: len(raw) - len(raw.lstrip())]
        line = (indent + _DECORATION_EDGES.sub("", raw.lstrip().rstrip())).rstrip()
        if line.strip() == "" and (not lines or lines[-1] == ""):
            continue
        if lines and line == lines[-1] and line:
            continue
        lines.append(line if line.strip() else "")
    return "\n".join(lines).strip()


class VisionCaptionerError(Exception):
    """The captioner is unreachable or returned something unusable.

    Callers MUST catch this and degrade gracefully (e.g. fall back to the
    honest "can't see" note) -- a captioner outage must never break or hang
    the main chat turn.
    """


class VisionCaptioner:
    """Cliente de la visión local: copia el texto y describe la imagen, a la vez."""

    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 120.0,
        *,
        ocr_model: str | None = OCR_MODEL,
        describe_model: str | None = DESCRIBE_MODEL,
        post_fn: PostFn | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.ocr_model = ocr_model or None
        self.describe_model = describe_model or None
        self._post_fn = post_fn
        self._cache: OrderedDict[str, str] = OrderedDict()
        self._lock = threading.Lock()

    def caption(self, image_url: str) -> str:
        """Lo que hay en la imagen (data: URI o URL http): la descripción, la tarjeta del error y el texto.

        La misma imagen se mira una sola vez; un fallo no se recuerda (se reintenta en el próximo turno).

        Raises:
            VisionCaptionerError: si no salió nada usable de ninguno de los dos modelos.
        """
        key = hashlib.sha256(image_url.encode()).hexdigest()
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        caption = self._look(image_url)
        with self._lock:
            self._cache[key] = caption
            while len(self._cache) > CACHE_SIZE:
                self._cache.popitem(last=False)
        return caption

    def _look(self, image_url: str) -> str:
        asks = [
            (model, prompt, tokens)
            for model, prompt, tokens in (
                (self.describe_model, DESCRIBE_PROMPT, 200),
                (self.ocr_model, OCR_PROMPT, 700),
            )
            if model
        ]
        if not asks:
            raise VisionCaptionerError("no hay ningún modelo de visión configurado")
        with ThreadPoolExecutor(max_workers=len(asks)) as pool:
            futures = [pool.submit(self._ask, model, prompt, tokens, image_url) for model, prompt, tokens in asks]
            answers: dict[str, str] = {}
            failures: list[str] = []
            for (model, _, _), future in zip(asks, futures, strict=True):
                try:
                    answers[model] = future.result()
                except Exception as exc:  # noqa: BLE001 - un modelo caído no tumba al otro
                    failures.append(f"{model}: {exc}")
                    logger.warning("visión local: %s falló: %s", model, exc)
        parts = []
        if answers.get(self.describe_model or ""):
            parts.append(answers[self.describe_model])
        text = clean_ocr_text(answers.get(self.ocr_model or "", ""))
        if len(text.strip()) >= MIN_OCR_CHARS:
            # Sólo con texto largo: en una captura corta la tarjeta repetía lo mismo y la charla
            # contestaba igual con 100 tokens más (medido el 12/11 con tres errores). En una pantalla
            # larga, tarjeta y recorte la dejaron en la mitad (821 → 412 tokens) y acertó igual.
            card = error_card(text) if len(text) > LONG_TEXT_CHARS else None
            if card:
                excerpt, dropped = trim_around_errors(text)
                if dropped:
                    parts.append(card.render())
                    text = f"{excerpt}\n(Recortado: quedaron las líneas alrededor del error; se sacaron {dropped}.)"
            parts.append(f"Texto visible, copiado tal cual:\n{text}")
            if self.describe_model in answers and answers[self.describe_model]:
                # El modelo que describe inventa detalles (el 12/11 «leyó» una contraseña donde había
                # un texto de ayuda): lo copiado manda.
                parts.append(TRUST_NOTE)
        if not parts:
            raise VisionCaptionerError(
                "la visión local no devolvió nada: " + ("; ".join(failures) or "respuestas vacías")
            )
        return "\n\n".join(parts)

    def _ask(self, model: str, prompt: str, max_tokens: int, image_url: str) -> str:
        payload = {
            "model": model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "image_url", "image_url": {"url": image_url}},
                        {"type": "text", "text": prompt},
                    ],
                }
            ],
            "max_tokens": max_tokens,
            "temperature": 0.1,
        }
        url = f"{self.base_url}/v1/chat/completions"
        data = self._post_fn(url, payload) if self._post_fn is not None else self._http_post(url, payload)
        try:
            content = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise VisionCaptionerError(f"respuesta con forma inesperada: {exc}") from exc
        return (content or "").strip()

    def _http_post(self, url: str, payload: dict) -> dict:
        import httpx

        try:
            response = httpx.post(url, json=payload, timeout=self.timeout)
            response.raise_for_status()
            return response.json()
        except httpx.HTTPError as exc:
            raise VisionCaptionerError(f"vision captioner unreachable: {exc}") from exc


def build_vision_captioner() -> VisionCaptioner | None:
    """El cliente de la visión local según el entorno, o None si está apagada.

    Env:
        DAIMON_VISION_BASE_URL: el núcleo local de `scripts/start-nucleo.sh` (default :8005).
            Tiene que ser de esta máquina: con otra dirección no se arma cliente (la captura no sale).
            Si no hay nada escuchando, el primer `caption()` falla y quien llama cae al
            aviso honesto, igual que antes de que existiera.
        DAIMON_VISION_OCR_MODEL / DAIMON_VISION_DESCRIBE_MODEL: los alias de cada modelo
            (default daimon-ocr y daimon-vista); vacío apaga ése.
        DAIMON_VISION_TIMEOUT: segundos por pedido (default 120: en el procesador tarda 12–20 s,
            más si la máquina está ocupada).
        DAIMON_VISION_DISABLED: "1"/"true" para no armar cliente.
    """
    if os.environ.get("DAIMON_VISION_DISABLED", "").strip().lower() in ("1", "true"):
        return None
    try:
        timeout = float(os.environ.get("DAIMON_VISION_TIMEOUT", "") or 120)
    except ValueError:
        logger.warning("DAIMON_VISION_TIMEOUT=%r no es un número: uso 120 s", os.environ.get("DAIMON_VISION_TIMEOUT"))
        timeout = 120.0
    base_url = os.environ.get("DAIMON_VISION_BASE_URL", DEFAULT_BASE_URL)
    if not is_local_url(base_url):
        # La captura es la pantalla de la persona: no sale de la máquina por una línea olvidada.
        logger.warning("DAIMON_VISION_BASE_URL=%s no es de esta máquina: la visión local queda apagada", base_url)
        return None
    return VisionCaptioner(
        base_url,
        timeout,
        ocr_model=os.environ.get("DAIMON_VISION_OCR_MODEL", OCR_MODEL),
        describe_model=os.environ.get("DAIMON_VISION_DESCRIBE_MODEL", DESCRIBE_MODEL),
    )
