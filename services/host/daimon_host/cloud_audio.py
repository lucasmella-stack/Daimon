"""Audio por nube: transcribir y hablar con un proveedor OpenAI-compatible.

Dos llamadas, las del contrato de OpenAI que también sirven Groq y otros:
`POST {base}/audio/transcriptions` (multipart con el audio) y
`POST {base}/audio/speech` (JSON; devuelve el audio). El host las usa cuando la
persona eligió un motor de nube para el oído o la voz en Modelos.

Qwen (DashScope) es la excepción para la voz: no ofrece `/audio/speech`, habla
su propia API (ver `_qwen_speech`).

Los errores se normalizan: nunca viaja al panel el cuerpo de la respuesta del
proveedor ni el texto de la excepción, que pueden traer la credencial.
"""

from __future__ import annotations

import base64
import io
import itertools
import json
import wave
from collections.abc import Iterator
from urllib.parse import urlsplit

import httpx

from .presets import QWEN_PROVIDER
from .provider_connections import ProviderConnection

# El PCM del contrato de OpenAI: 24 kHz, 16 bits, mono, little-endian.
SPEECH_PCM_SAMPLE_RATE = 24000
DEFAULT_SPEECH_VOICE = "alloy"
_TIMEOUT = httpx.Timeout(60.0, connect=10.0)

# Qwen: una voz de hombre como la de Daimon, y lo más largo que acepta por pedido.
QWEN_DEFAULT_VOICE = "Ethan"
QWEN_MAX_CHARS = 600
_QWEN_SPEECH_PATH = "/api/v1/services/aigc/multimodal-generation/generation"


class CloudAudioError(RuntimeError):
    """El proveedor no pudo. El mensaje es seguro de mostrar: sólo proveedor y motivo."""


def _client(transport: httpx.BaseTransport | None) -> httpx.Client:
    return httpx.Client(timeout=_TIMEOUT, transport=transport)


def _fail(connection: ProviderConnection, exc: Exception) -> CloudAudioError:
    if isinstance(exc, httpx.HTTPStatusError):
        return CloudAudioError(f"{connection.provider} respondió {exc.response.status_code}")
    if isinstance(exc, httpx.TimeoutException):
        return CloudAudioError(f"{connection.provider} no respondió a tiempo")
    return CloudAudioError(f"no se pudo hablar con {connection.provider}")


def transcribe(
    connection: ProviderConnection,
    api_key: str,
    model: str,
    *,
    audio: bytes,
    filename: str = "audio.wav",
    language: str | None = None,
    prompt: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> str:
    """El texto de un audio, transcripto por el proveedor.

    Raises:
        CloudAudioError: El proveedor falló o no devolvió texto.
    """
    data = {"model": model, "response_format": "json"}
    if language:
        data["language"] = language
    if prompt:
        data["prompt"] = prompt
    try:
        with _client(transport) as client:
            response = client.post(
                f"{connection.base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                data=data,
                files={"file": (filename, audio, "audio/wav")},
            )
            response.raise_for_status()
            text = response.json().get("text")
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        raise _fail(connection, exc) from None
    if not isinstance(text, str):
        raise CloudAudioError(f"{connection.provider} no devolvió texto")
    return text


def speech(
    connection: ProviderConnection,
    api_key: str,
    model: str,
    *,
    text: str,
    voice: str | None,
    response_format: str,
    transport: httpx.BaseTransport | None = None,
) -> Iterator[bytes]:
    """El audio de un texto, en trozos a medida que el proveedor lo entrega.

    El primer trozo se pide antes de devolver el iterador: si el proveedor
    rechaza el pedido, falla acá y no a mitad de una respuesta ya empezada.

    Raises:
        CloudAudioError: El proveedor rechazó el pedido o no respondió.
    """
    if connection.provider == QWEN_PROVIDER:
        return _qwen_speech(
            connection, api_key, model, text=text, voice=voice, wav=response_format == "wav", transport=transport
        )
    client = _client(transport)
    request = client.build_request(
        "POST",
        f"{connection.base_url}/audio/speech",
        headers={"Authorization": f"Bearer {api_key}"},
        json={
            "model": model,
            "input": text,
            "voice": voice or DEFAULT_SPEECH_VOICE,
            "response_format": response_format,
        },
    )
    try:
        response = client.send(request, stream=True)
        response.raise_for_status()
    except httpx.HTTPError as exc:
        client.close()
        raise _fail(connection, exc) from None

    def chunks() -> Iterator[bytes]:
        try:
            yield from response.iter_bytes(4096)
        except httpx.HTTPError as exc:
            # El proveedor se cortó a mitad del audio: mismo error normalizado que al pedirlo.
            raise _fail(connection, exc) from None
        finally:
            response.close()
            client.close()

    return chunks()


def _qwen_url(connection: ProviderConnection) -> str:
    """La API propia de Qwen vive en el mismo origen que su modo compatible: así sale la región."""
    origin = urlsplit(connection.base_url)
    return f"{origin.scheme}://{origin.netloc}{_QWEN_SPEECH_PATH}"


def _qwen_request(
    client: httpx.Client, connection: ProviderConnection, api_key: str, model: str, text: str, voice: str | None
) -> httpx.Request:
    return client.build_request(
        "POST",
        _qwen_url(connection),
        headers={"Authorization": f"Bearer {api_key}", "X-DashScope-SSE": "enable"},
        json={
            "model": model,
            "input": {"text": text, "voice": voice or QWEN_DEFAULT_VOICE, "language_type": "Spanish"},
        },
    )


def _qwen_pieces(text: str) -> list[str]:
    """El texto en trozos que Qwen acepta, cortados entre palabras y sin perder nada."""
    pieces: list[str] = []
    rest = text
    while len(rest) > QWEN_MAX_CHARS:
        window = rest[:QWEN_MAX_CHARS]
        # Mejor al final de una oración; si no hay, entre palabras; si tampoco, donde caiga.
        cut = max(window.rfind(". "), window.rfind("? "), window.rfind("! "))
        cut = cut + 1 if cut > 0 else window.rfind(" ")
        if cut <= 0:
            cut = QWEN_MAX_CHARS
        pieces.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    if rest:
        pieces.append(rest)
    return pieces


def _qwen_pcm(response: httpx.Response, connection: ProviderConnection) -> Iterator[bytes]:
    """El PCM de cada evento del stream de Qwen; un evento de error corta con un error seguro."""
    for line in response.iter_lines():
        if not line.startswith("data:"):
            continue
        try:
            event = json.loads(line[5:])
            if event.get("code") or event.get("status_code", 200) != 200:
                raise CloudAudioError(f"{connection.provider} no pudo con la voz")
            data = ((event.get("output") or {}).get("audio") or {}).get("data") or ""
            chunk = base64.b64decode(data)
        except (ValueError, AttributeError, TypeError):
            raise CloudAudioError(f"{connection.provider} devolvió un audio que no se entiende") from None
        if chunk:
            yield chunk


def _wav(pcm: bytes) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SPEECH_PCM_SAMPLE_RATE)
        out.writeframes(pcm)
    return buffer.getvalue()


def _qwen_speech(
    connection: ProviderConnection,
    api_key: str,
    model: str,
    *,
    text: str,
    voice: str | None,
    wav: bool,
    transport: httpx.BaseTransport | None,
) -> Iterator[bytes]:
    """La voz de Qwen: su API propia, en stream, con PCM de 16 bits mono a 24 kHz en base64.

    Es el mismo PCM que pide el contrato de OpenAI, así que el shell no se entera.
    Pide el primer trozo antes de devolver, como `speech`.
    """
    pieces = _qwen_pieces(text)
    client = _client(transport)

    def open_piece(piece: str) -> httpx.Response:
        try:
            response = client.send(_qwen_request(client, connection, api_key, model, piece, voice), stream=True)
            response.raise_for_status()
        except httpx.HTTPError as exc:
            client.close()
            raise _fail(connection, exc) from None
        return response

    first = open_piece(pieces[0])

    def chunks() -> Iterator[bytes]:
        try:
            for index, piece in enumerate(pieces):
                response = first if index == 0 else open_piece(piece)
                try:
                    yield from _qwen_pcm(response, connection)
                finally:
                    response.close()
        except httpx.HTTPError as exc:
            raise _fail(connection, exc) from None
        finally:
            client.close()

    if wav:
        return iter([_wav(b"".join(chunks()))])
    # Qwen avisa un error con HTTP 200, en el primer evento: se lee antes de empezar a responder.
    stream = chunks()
    head = next(stream, b"")
    return itertools.chain([head], stream)


_SERVICE = {"stt": "transcripción", "tts": "voz"}


def _silence_wav(seconds: float = 0.5, rate: int = 16000) -> bytes:
    """Medio segundo de silencio: lo mínimo que un proveedor acepta para transcribir."""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(b"\x00\x00" * int(seconds * rate))
    return buffer.getvalue()


def probe(
    connection: ProviderConnection,
    api_key: str,
    model: str,
    sense: str,
    *,
    voice: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> None:
    """Un pedido mínimo y real al proveedor: ¿hace voz o transcripción con ese modelo?

    Se corre antes de aceptar un motor de nube. Un proveedor de chat conectado no
    por eso sirve audio (DeepSeek no lo sirve), y guardarlo igual dejaba la voz y
    el dictado rotos hasta que alguien miraba el log.

    Raises:
        CloudAudioError: Con el motivo, seguro de mostrar: no ofrece el servicio,
            no acepta el modelo, rechazó la credencial o no respondió.
    """
    service = _SERVICE[sense]
    try:
        with _client(transport) as client:
            if sense == "tts" and connection.provider == QWEN_PROVIDER:
                # Alcanza con que acepte el pedido: el audio no se baja.
                response = client.send(_qwen_request(client, connection, api_key, model, "Hola.", voice), stream=True)
                response.close()
            elif sense == "tts":
                request = client.build_request(
                    "POST",
                    f"{connection.base_url}/audio/speech",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json={
                        "model": model,
                        "input": "Hola.",
                        "voice": voice or DEFAULT_SPEECH_VOICE,
                        "response_format": "pcm",
                    },
                )
                # Alcanza con que acepte el pedido: el audio no se baja.
                response = client.send(request, stream=True)
                response.close()
            else:
                response = client.post(
                    f"{connection.base_url}/audio/transcriptions",
                    headers={"Authorization": f"Bearer {api_key}"},
                    data={"model": model, "response_format": "json"},
                    files={"file": ("probe.wav", _silence_wav(), "audio/wav")},
                )
    except httpx.TimeoutException:
        raise CloudAudioError(f"{connection.provider} no respondió a tiempo.") from None
    except httpx.HTTPError:
        raise CloudAudioError(f"No se pudo hablar con {connection.provider}.") from None
    status = response.status_code
    if status < 400:
        return
    if status in (404, 405):
        raise CloudAudioError(f"{connection.provider} no ofrece {service} (respondió {status}).")
    if status == 402:
        raise CloudAudioError(f"{connection.provider} pide saldo o un plan pago para {service} (respondió 402).")
    if status in (401, 403):
        raise CloudAudioError(f"{connection.provider} rechazó la credencial para {service} (respondió {status}).")
    if status in (400, 422):
        raise CloudAudioError(f"{connection.provider} no acepta ese modelo para {service} (respondió {status}).")
    raise CloudAudioError(f"{connection.provider} no pudo con {service} (respondió {status}).")
