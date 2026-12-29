"""`/v1/senses/*` — los sentidos de Modelos.

El modelo de Whisper local (`/whisper`), y para la vista, el oído y la voz, si
se resuelven en la máquina o en un modelo de nube (`/vision`, `/stt`, `/tts`).
Con un motor de nube elegido, el host habla hacia el shell el contrato de los
servidores locales (`/stt/inference` como whisper-server, `/tts/v1/tts[/stream]`
como el servidor de voz) y por detrás llama al proveedor.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .. import cloud_audio, vision_probe
from ..backends import Backend, OpenAICompatBackend
from ..live_response import LiveResponse
from ..provider_connections import ProviderConnection, ProviderConnectionStore
from ..senses import (
    LOCAL_VISION,
    PHONE_FOLLOWS_PC,
    SenseRoute,
    WhisperManager,
    phone_stt_fallback,
    phone_stt_route,
    save_phone_stt_fallback,
    save_phone_stt_route,
    save_sense_route,
    sense_route,
)


class WhisperChoice(BaseModel):
    model: str


class PhoneFallbackChoice(BaseModel):
    fallback: Literal["none", "android"]


class VisionChoice(BaseModel):
    target: str
    model: str | None = None
    # Sólo la voz la usa: el nombre de voz que pide el proveedor.
    voice: str | None = Field(default=None, max_length=120)


class SpeakRequest(BaseModel):
    """El pedido del servidor de voz local; `voice_id` e idioma se aceptan y no se usan."""

    text: str
    voice_id: str | None = None
    language: str | None = None


def build_senses_router(
    manager: WhisperManager | None = None,
    connections: ProviderConnectionStore | None = None,
    audio_transport: httpx.BaseTransport | None = None,
    vision_backend: Callable[..., Backend] | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/v1/senses")
    whisper = manager or WhisperManager()

    @router.get("/whisper")
    def get_whisper() -> dict:
        """Qué modelo está elegido, cuál anda de verdad y cuáles hay para instalar."""
        return whisper.state()

    @router.post("/whisper/{model_id}/install", status_code=202)
    def install_whisper(model_id: str, activate: bool = False) -> dict:
        """Baja el modelo; con `activate=true`, al terminar lo deja andando."""
        try:
            whisper.install(model_id, activate=activate)
        except KeyError:
            raise HTTPException(status_code=404, detail="unknown whisper model") from None
        except RuntimeError:
            raise HTTPException(status_code=409, detail="whisper is already restarting") from None
        except OSError:
            raise HTTPException(status_code=500, detail="could not save the whisper choice") from None
        return whisper.state()

    @router.put("/whisper")
    def put_whisper(choice: WhisperChoice) -> dict:
        try:
            whisper.activate(choice.model)
        except KeyError:
            raise HTTPException(status_code=404, detail="unknown whisper model") from None
        except FileNotFoundError:
            raise HTTPException(status_code=409, detail="whisper model is not installed") from None
        except RuntimeError:
            raise HTTPException(status_code=409, detail="whisper is already restarting") from None
        except OSError:
            raise HTTPException(status_code=500, detail="could not save the whisper choice") from None
        return whisper.state()

    def _state(route: SenseRoute) -> dict:
        """La elección y si de verdad se puede usar: una conexión borrada o sin credencial no sirve."""
        available = True
        if route.is_cloud:
            available = bool(
                connections is not None
                and connections.get(route.target) is not None
                and connections.api_key(route.target)
            )
        return {**route.as_dict(), "available": available}

    def _probe(sense: str, route: SenseRoute) -> None:
        """Prueba el motor de audio contra el proveedor antes de aceptarlo.

        Raises:
            HTTPException: 422 con el motivo si no sirve; lo elegido antes queda como estaba.
        """
        connection = connections.get(route.target) if connections is not None else None
        api_key = connections.api_key(route.target) if connection is not None and connections is not None else None
        if connection is None or not api_key:
            raise HTTPException(status_code=422, detail="Esa conexión no tiene credencial.")
        try:
            cloud_audio.probe(
                connection, api_key, route.model or "", sense, voice=route.voice, transport=audio_transport
            )
        except cloud_audio.CloudAudioError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

    def _probe_vision(route: SenseRoute) -> None:
        """Le muestra una imagen de prueba al modelo elegido para ver, antes de aceptarlo.

        Raises:
            HTTPException: 422 con el motivo si no ve; la vista queda como estaba.
        """
        connection = connections.get(route.target) if connections is not None else None
        api_key = connections.api_key(route.target) if connection is not None and connections is not None else None
        if connection is None or not api_key:
            raise HTTPException(status_code=422, detail="Esa conexión no tiene credencial.")
        model = route.model or connection.default_model
        backend = (vision_backend or OpenAICompatBackend)(
            connection.base_url,
            model,
            api_key=api_key,
            max_tokens_param=connection.max_tokens_param,
            extra_body=connection.extra_body,
            provider_id=connection.provider,
        )
        try:
            vision_probe.probe(backend, provider=connection.provider, model=model)
        except vision_probe.VisionProbeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

    def _choose(sense: str, choice: VisionChoice) -> dict:
        if choice.target == LOCAL_VISION:
            route = SenseRoute()
        else:
            model = (choice.model or "").strip()
            if not model:
                raise HTTPException(status_code=400, detail="a cloud target needs a model")
            if connections is None or connections.get(choice.target) is None:
                raise HTTPException(status_code=404, detail="unknown provider connection")
            voice = (choice.voice or "").strip() or None
            route = SenseRoute(target=choice.target, model=model, voice=voice if sense == "tts" else None)
            if sense in ("stt", "tts"):
                _probe(sense, route)
            else:
                _probe_vision(route)
        save_sense_route(sense, route)
        return _state(route)

    def _cloud(sense: str) -> tuple[ProviderConnection, str, SenseRoute]:
        """La conexión, su credencial y la elección del motor de nube de un sentido.

        Raises:
            HTTPException: 409 si el sentido es local o su conexión ya no sirve.
        """
        route = sense_route(sense)
        connection = connections.get(route.target) if route.is_cloud and connections is not None else None
        api_key = connections.api_key(route.target) if connection is not None and connections is not None else None
        if connection is None or not api_key:
            raise HTTPException(status_code=409, detail=f"{sense} is not using a cloud engine")
        return connection, api_key, route

    @router.get("/vision")
    def get_vision() -> dict:
        """Con qué se ven las imágenes: `local` o un modelo de una conexión."""
        return _state(sense_route("vision"))

    @router.put("/vision")
    def put_vision(choice: VisionChoice) -> dict:
        return _choose("vision", choice)

    @router.get("/stt")
    def get_stt() -> dict:
        """Con qué se transcribe el micrófono: el Whisper local o un modelo de una conexión."""
        return _state(sense_route("stt"))

    @router.put("/stt")
    def put_stt(choice: VisionChoice) -> dict:
        return _choose("stt", choice)

    def _phone_state() -> dict:
        route = phone_stt_route()
        return {
            "follows_pc": route is None,
            "route": _state(route or sense_route("stt")),
            "fallback": phone_stt_fallback(),
        }

    @router.get("/stt/phone")
    def get_stt_phone() -> dict:
        """El oído del teléfono: si sigue a la PC, el motor que usa de verdad y su respaldo."""
        return _phone_state()

    @router.put("/stt/phone")
    def put_stt_phone(choice: VisionChoice) -> dict:
        """`pc` vuelve a seguir a la PC; `local` es el Whisper de la PC; si no, una conexión y su modelo."""
        if choice.target == PHONE_FOLLOWS_PC:
            save_phone_stt_route(None)
            return _phone_state()
        if choice.target == LOCAL_VISION:
            save_phone_stt_route(SenseRoute())
            return _phone_state()
        model = (choice.model or "").strip()
        if not model:
            raise HTTPException(status_code=400, detail="a cloud target needs a model")
        if connections is None or connections.get(choice.target) is None:
            raise HTTPException(status_code=404, detail="unknown provider connection")
        route = SenseRoute(target=choice.target, model=model)
        _probe("stt", route)
        save_phone_stt_route(route)
        return _phone_state()

    @router.put("/stt/phone/fallback")
    def put_stt_phone_fallback(choice: PhoneFallbackChoice) -> dict:
        """Si la PC no contesta: `none` (no dicta) o `android` (el reconocedor del teléfono)."""
        save_phone_stt_fallback(choice.fallback)
        return _phone_state()

    @router.get("/tts")
    def get_tts() -> dict:
        """Con qué habla Daimon: el servidor de voz local o un modelo de una conexión."""
        return _state(sense_route("tts"))

    @router.put("/tts")
    def put_tts(choice: VisionChoice) -> dict:
        return _choose("tts", choice)

    @router.post("/stt/inference")
    def stt_inference(
        file: UploadFile | None = File(default=None),  # noqa: B008 - así declara FastAPI un archivo
        language: str | None = Form(default=None),
        prompt: str | None = Form(default=None),
    ) -> dict:
        """El `POST /inference` de whisper-server, contestado por el proveedor de nube."""
        connection, api_key, route = _cloud("stt")
        if file is None:
            # El sondeo del shell es un POST vacío: vivo, pero sin nada que transcribir.
            raise HTTPException(status_code=400, detail="missing audio file")
        try:
            text = cloud_audio.transcribe(
                connection,
                api_key,
                route.model or connection.default_model,
                audio=file.file.read(),
                filename=file.filename or "audio.wav",
                language=language,
                prompt=prompt,
                transport=audio_transport,
            )
        except cloud_audio.CloudAudioError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from None
        return {"text": text}

    def _speak(request: SpeakRequest, response_format: str):
        connection, api_key, route = _cloud("tts")
        text = request.text.strip()
        if not text:
            raise HTTPException(status_code=400, detail="text cannot be empty")
        try:
            return cloud_audio.speech(
                connection,
                api_key,
                route.model or connection.default_model,
                text=text,
                voice=route.voice,
                response_format=response_format,
                transport=audio_transport,
            )
        except cloud_audio.CloudAudioError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from None

    @router.post("/tts/v1/tts/stream")
    def tts_stream(request: SpeakRequest) -> LiveResponse:
        """El `/v1/tts/stream` del servidor de voz: PCM crudo, con su frecuencia en un header."""
        return LiveResponse(
            _speak(request, "pcm"),
            media_type="application/octet-stream",
            headers={
                "X-Daimon-Sample-Rate": str(cloud_audio.SPEECH_PCM_SAMPLE_RATE),
                "X-Daimon-Channels": "1",
                "X-Daimon-Format": "pcm_s16le",
                "X-Daimon-Stream-Source": "cloud",
                "Cache-Control": "no-cache",
            },
        )

    @router.post("/tts/v1/tts")
    def tts_wav(request: SpeakRequest) -> Response:
        """El `/v1/tts` del servidor de voz: el WAV entero, para cuando el stream no anda."""
        try:
            audio = b"".join(_speak(request, "wav"))
        except cloud_audio.CloudAudioError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from None
        return Response(content=audio, media_type="audio/wav")

    return router
