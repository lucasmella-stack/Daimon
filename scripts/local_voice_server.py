"""Daimon local voice server: one HTTP surface, pluggable TTS engines.

Engine is chosen per voice pack from its manifest ``engine`` field (see
``voice_engines.py``): ``piper`` for real-time live chat, ``xtts-v2`` for
zero-shot cloned voices. Raw PCM streams carry their sample rate in a header so
the browser plays either engine without prior knowledge.
"""

from __future__ import annotations

import base64
import hmac
import json
import os
import re
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Iterator, cast
from urllib.parse import urlparse

# Make ``voice_engines`` importable whether this file is run as a script
# (scripts/ is sys.path[0]) or imported as ``scripts.local_voice_server`` by pytest.
_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from voice_engines import EngineRegistry, VoicePack, engine_installed  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
VOICE_PACKS_DIR = Path(os.environ.get("DAIMON_VOICE_PACKS_DIR", ROOT / "voice-packs"))
# Sólo en esta máquina: la app de escritorio y el host (que la pasa al teléfono) la usan por
# 127.0.0.1. Para un shell remoto por tailnet hay que abrirla a propósito
# (DAIMON_VOICE_HOST=0.0.0.0); con DAIMON_API_KEY, lo que no venga de casa pide la clave
# (ver _request_allowed).
HOST = os.environ.get("DAIMON_VOICE_HOST", "127.0.0.1")
PORT = int(os.environ.get("DAIMON_VOICE_PORT", "7869"))
WARMUP_VOICE = os.environ.get("DAIMON_TTS_WARMUP_VOICE", "marvin-piper")

# Generic PCM framing constants (engine-agnostic; sample rate is per engine).
PCM_BYTES_PER_SAMPLE = 2
PCM_STREAM_CHUNK_BYTES = int(os.environ.get("DAIMON_TTS_PCM_CHUNK_BYTES", "4096"))

ALLOWED_ORIGINS = {
    "http://daimon.localhost",
    "https://daimon.localhost",
    "http://daimon.local",
    "https://daimon.local",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    # Puerto del preview del shell servido por el lanzador (issue #265):
    # movido fuera del 5173, el default de Vite.
    "http://localhost:5273",
    "http://127.0.0.1:5273",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    # Tauri: subdominio http en Windows/macOS, ESQUEMA tauri:// en Linux
    # (WebKitGTK). Faltar acá = Marvin mudo en la app de escritorio: el fetch
    # del TTS muere por CORS con el server perfectamente sano. Espeja
    # services/host/daimon_host/origins.py y host-rs/src/auth.rs.
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    # Capacitor Android WebView origins (the phone app).
    "http://localhost",
    "https://localhost",
    "capacitor://localhost",
}
CLIENT_DISCONNECT_ERRORS = (BrokenPipeError, ConnectionAbortedError, ConnectionResetError)

# La clave compartida es la misma del host: `DAIMON_API_KEY` del entorno o, si no está, la de
# services/host/.env (la que lee el host). Sin clave la autenticación queda apagada, igual que
# en el host (services/host/daimon_host/api_key.py, host-rs/src/auth.rs).
HOST_ENV_FILE = ROOT / "services" / "host" / ".env"
API_KEY_HEADER = "X-Daimon-Key"
# Los nombres de esta máquina: un Host que no es uno de estos y llega por loopback es un
# dominio ajeno apuntado a 127.0.0.1 (DNS rebinding). Espeja daimon_host/origins.py.
_LOCAL_HOSTNAMES = frozenset({"localhost", "127.0.0.1", "::1", "daimon.localhost", "daimon.local", "tauri.localhost"})
_LOOPBACK_PEERS = frozenset({"127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"})


def configured_api_key(env_file: Path = HOST_ENV_FILE) -> str:
    """La clave compartida, o "" si no hay (autenticación apagada)."""
    if key := os.environ.get("DAIMON_API_KEY", "").strip():
        return key
    try:
        lines = env_file.read_text(encoding="utf-8").splitlines()
    except OSError:
        return ""
    for line in lines:
        name, sep, value = line.strip().removeprefix("export ").partition("=")
        if sep and name.strip() == "DAIMON_API_KEY":
            return value.strip().strip("\"'")
    return ""


def _local_host(host: str | None) -> bool:
    if not host:
        return True
    name = host.strip().lower()
    if name.startswith("["):
        name = name[1:].split("]", 1)[0]
    elif name.count(":") == 1:
        name = name.split(":", 1)[0]
    return name in _LOCAL_HOSTNAMES


def _request_allowed(*, peer: str | None, host: str | None, origin: str | None, supplied: str | None, key: str) -> bool:
    """El mismo contrato que el host: con clave configurada, la clave o un pedido de casa.

    De casa es: el socket es loopback, el Host nombra a esta máquina y el Origin es una de las
    ventanas locales (o no hay navegador de por medio). Un *.ts.net no cuenta como de casa.
    """
    if not key or hmac.compare_digest(supplied or "", key):
        return True
    return peer in _LOOPBACK_PEERS and _local_host(host) and (origin is None or origin in ALLOWED_ORIGINS)


def _is_tailscale_origin(origin: str | None) -> bool:
    """A Tailscale MagicDNS origin like http(s)://host.tailnet.ts.net(:port)."""
    if not origin or not (origin.startswith("http://") or origin.startswith("https://")):
        return False
    host = origin.split("://", 1)[1].split(":", 1)[0]
    return host.endswith(".ts.net")

REGISTRY = EngineRegistry()
_warm_voices: set[str] = set()
_warm_lock = threading.Lock()


class VoiceServerHandler(BaseHTTPRequestHandler):
    server_version = "DaimonVoice/0.2"
    # HTTP/1.1 is required for the manually-framed `Transfer-Encoding: chunked`
    # PCM stream to be valid: under the BaseHTTPRequestHandler default (HTTP/1.0)
    # strict clients — notably the Android WebView — ignore chunked and read the
    # raw framed body, splicing the hex length prefixes into the PCM (deafening
    # white noise). Every non-chunked response already sends Content-Length (204
    # OPTIONS carries no body), so keep-alive has an unambiguous end for each.
    protocol_version = "HTTP/1.1"

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def _refuse_unless_allowed(self) -> bool:
        """Responde 401 y devuelve True si el pedido no trae la clave ni viene de casa."""
        allowed = _request_allowed(
            peer=self.client_address[0] if self.client_address else None,
            host=self.headers.get("Host"),
            origin=self.headers.get("Origin"),
            supplied=self.headers.get(API_KEY_HEADER),
            key=configured_api_key(),
        )
        if not allowed:
            # Sin leer el cuerpo: se corta la conexión para que no se lea como el próximo pedido.
            self.close_connection = True
            self._send_json({"error": "invalid or missing API key"}, HTTPStatus.UNAUTHORIZED)
        return not allowed

    def do_GET(self) -> None:
        clean_path = _clean_path(self.path)

        # /v1/health queda abierta, como /health en el host: no expone nada.
        if clean_path != "/v1/health" and self._refuse_unless_allowed():
            return

        if clean_path == "/v1/health":
            self._send_json(
                {
                    "ok": True,
                    "engines": REGISTRY.supported(),
                    "packs_dir": str(VOICE_PACKS_DIR),
                    "warm_voices": sorted(_warm_voices),
                }
            )
            return

        if clean_path == "/v1/voices":
            self._send_json({"voices": usable_voice_packs()})
            return

        self._send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        try:
            clean_path = _clean_path(self.path)
            if self._refuse_unless_allowed():
                return
            # Sólo JSON: un POST text/plain desde cualquier página web no pide permiso a CORS
            # y llegaba igual al handler (import escribe archivos).
            content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                self.close_connection = True
                self._send_json({"error": "Content-Type must be application/json"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
                return
            if clean_path == "/v1/voices/import":
                self._handle_import()
            elif clean_path == "/v1/tts":
                self._handle_tts()
            elif clean_path == "/v1/tts/stream":
                self._handle_tts_stream()
            else:
                self._send_json({"error": "not found"}, HTTPStatus.NOT_FOUND)
        except CLIENT_DISCONNECT_ERRORS:
            return
        except Exception as exc:
            try:
                self._send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            except CLIENT_DISCONNECT_ERRORS:
                return

    def _handle_import(self) -> None:
        payload = self._read_json_body()
        voice_id = normalize_voice_id(read_required_string(payload, "id"))
        label = read_required_string(payload, "label")
        language = read_optional_string(payload, "language") or "es"
        reference = read_required_string(payload, "reference_audio_base64")

        pack_dir = VOICE_PACKS_DIR / voice_id
        pack_dir.mkdir(parents=True, exist_ok=True)
        (pack_dir / "reference.wav").write_bytes(decode_data_url(reference))
        (pack_dir / "manifest.json").write_text(
            json.dumps(
                {
                    "id": voice_id,
                    "label": label,
                    "language": language,
                    "engine": "xtts-v2",
                    "reference_audio": "reference.wav",
                },
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        self._send_json({"ok": True, "voice_id": voice_id})

    def _handle_tts(self) -> None:
        text, voice, language = self._read_synth_request()
        engine = REGISTRY.for_voice(voice)
        wav = engine.synthesize_wav(text=text, language=language, voice=voice)
        self._send_audio(wav)

    def _handle_tts_stream(self) -> None:
        text, voice, language = self._read_synth_request()
        engine = REGISTRY.for_voice(voice)
        sample_rate = engine.sample_rate(voice)
        chunks, source = engine.open_stream(text=text, language=language, voice=voice)

        self.send_response(HTTPStatus.OK)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("X-Daimon-Sample-Rate", str(sample_rate))
        self.send_header("X-Daimon-Channels", "1")
        self.send_header("X-Daimon-Format", "pcm_s16le")
        self.send_header("X-Daimon-Stream-Source", source)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        try:
            for pcm in chunks:
                for frame in chunk_pcm_bytes(pcm):
                    if frame:
                        self._write_chunk(frame)
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except CLIENT_DISCONNECT_ERRORS:
            return

    def _read_synth_request(self) -> tuple[str, VoicePack, str]:
        payload = self._read_json_body()
        text = read_required_string(payload, "text").strip()
        if not text:
            raise ValueError("text cannot be empty")
        voice = load_voice_pack(normalize_voice_id(read_required_string(payload, "voice_id")))
        language = read_optional_string(payload, "language") or voice.language
        return text, voice, language

    def _write_chunk(self, body: bytes) -> None:
        self.wfile.write(f"{len(body):x}\r\n".encode("ascii"))
        self.wfile.write(body)
        self.wfile.write(b"\r\n")
        self.wfile.flush()

    def _read_json_body(self) -> dict[str, object]:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8")
        payload = json.loads(body) if body else {}
        if not isinstance(payload, dict):
            raise ValueError("JSON body must be an object")
        return cast(dict[str, object], payload)

    def _send_json(self, payload: dict[str, object], status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self._write_body(body)

    def _send_audio(self, body: bytes) -> None:
        self.send_response(HTTPStatus.OK)
        self._send_cors_headers()
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self._write_body(body)

    def _write_body(self, body: bytes) -> None:
        try:
            self.wfile.write(body)
        except CLIENT_DISCONNECT_ERRORS:
            return

    def _send_cors_headers(self) -> None:
        origin = self.headers.get("Origin")
        # Allow the explicit list plus any Tailscale MagicDNS host (phone over a
        # tailnet), mirroring the main backends' CORS.
        allowed = origin if (origin in ALLOWED_ORIGINS or _is_tailscale_origin(origin)) else "http://localhost:5173"
        self.send_header("Access-Control-Allow-Origin", allowed)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Daimon-Key")
        self.send_header(
            "Access-Control-Expose-Headers",
            "X-Daimon-Sample-Rate, X-Daimon-Channels, X-Daimon-Format, X-Daimon-Stream-Source",
        )


def _clean_path(path: str) -> str:
    parsed = urlparse(path).path
    return parsed.rstrip("/") if parsed != "/" else parsed


def list_voice_packs() -> list[dict[str, object]]:
    voices: list[dict[str, object]] = []
    if not VOICE_PACKS_DIR.exists():
        return voices
    for manifest_path in sorted(VOICE_PACKS_DIR.glob("*/manifest.json")):
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(manifest, dict):
            voices.append(cast(dict[str, object], manifest))
    return voices


def usable_voice_packs() -> list[dict[str, object]]:
    """Las voces que este proceso puede hacer hablar: con su motor instalado y, las clonadas, con su grabación."""
    usable = []
    for manifest in list_voice_packs():
        reference = manifest.get("reference_audio")
        # Sin la referencia ya hecha, el motor la saca de la grabación original (`XttsEngine._reference_audio`).
        source = manifest.get("source_audio")
        recorded = reference and (VOICE_PACKS_DIR / str(manifest.get("id")) / str(reference)).is_file()
        if reference and not recorded and not (source and Path(str(source)).is_file()):
            continue
        if engine_installed(manifest.get("engine")):
            usable.append(manifest)
    return usable


def load_voice_pack(voice_id: str) -> VoicePack:
    manifest_path = VOICE_PACKS_DIR / voice_id / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"voice pack not found: {voice_id}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError(f"invalid voice manifest: {manifest_path}")
    return VoicePack.from_manifest(manifest_path.parent, cast(dict[str, object], manifest))


# --- generic PCM framing (engine-agnostic; covered by unit tests) ---------- #


def chunk_pcm_bytes(body: bytes) -> Iterator[bytes]:
    chunk_size = max(PCM_BYTES_PER_SAMPLE, PCM_STREAM_CHUNK_BYTES - (PCM_STREAM_CHUNK_BYTES % PCM_BYTES_PER_SAMPLE))
    for offset in range(0, len(body), chunk_size):
        yield body[offset : offset + chunk_size]


# --- warmup ----------------------------------------------------------------- #


#: Motores que no se precargan al arrancar: XTTS ocupa 2,8–3,8 GB en el procesador y pasa los 4 GB
#: mientras carga (medido el 14/11/2026, con Mellum y el núcleo arriba llenaba el swap). La voz por
#: defecto es Piper; una voz XTTS se carga en su primer pedido. `DAIMON_TTS_WARMUP_HEAVY=1` las
#: precarga como antes.
HEAVY_ENGINES = frozenset({"xtts-v2"})


def warmup() -> None:
    """Pre-load each voice pack's engine so the first request is not cold (sólo los livianos; ver HEAVY_ENGINES)."""
    heavy_too = os.environ.get("DAIMON_TTS_WARMUP_HEAVY") == "1"
    packs = sorted(VOICE_PACKS_DIR.glob("*/manifest.json"))
    if not packs:
        print("[voice] warmup: no voice packs found")
        return

    preferred = VOICE_PACKS_DIR / WARMUP_VOICE / "manifest.json"
    ordered = [preferred] + [p for p in packs if p != preferred] if preferred.exists() else packs

    for manifest_path in ordered:
        voice_id = manifest_path.parent.name
        try:
            voice = load_voice_pack(voice_id)
            if voice.engine in HEAVY_ENGINES and not heavy_too:
                print(f"[voice] warmup {voice_id}: {voice.engine} se carga en su primer pedido")
                continue
            print(f"[voice] warmup {voice_id} (engine={voice.engine})")
            REGISTRY.for_voice(voice).warmup(voice)
            with _warm_lock:
                _warm_voices.add(voice_id)
        except Exception as exc:
            print(f"[voice] warmup failed for {voice_id}: {exc}")


# --- request parsing helpers ------------------------------------------------ #


def decode_data_url(value: str) -> bytes:
    encoded = value.split(",", 1)[1] if "," in value else value
    return base64.b64decode(encoded)


def read_required_string(payload: dict[str, object], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str):
        raise ValueError(f"missing string field: {key}")
    return value


def read_optional_string(payload: dict[str, object], key: str) -> str | None:
    value = payload.get(key)
    return value if isinstance(value, str) else None


def normalize_voice_id(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9-]+", "-", value.lower()).strip("-")
    if not normalized:
        raise ValueError("voice id cannot be empty")
    return normalized


def main() -> None:
    VOICE_PACKS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"[voice] engines available: {REGISTRY.supported()}")
    if os.environ.get("DAIMON_TTS_SKIP_WARMUP") != "1":
        warmup()
    server = ThreadingHTTPServer((HOST, PORT), VoiceServerHandler)
    print(f"Daimon local voice server listening on http://{HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
