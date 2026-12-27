"""Los sentidos que se eligen en Cerebro → Modelos: el oído y la vista.

Whisper corre como un proceso aparte (`whisper-server`, lanzado por
`scripts/daimon`), con un modelo `ggml-*.bin`. Acá se sabe qué modelos hay, se
bajan a un clic y se cambia el que usa el servidor:

- **elegido**: lo que dice `.daimon-runtime/whisper.env`, que el lanzador lee.
- **andando**: el `-m` del proceso `whisper-server` vivo. Es la verdad; el
  elegido puede no estar andando todavía (o haber fallado el reinicio).
"""

from __future__ import annotations

import hashlib
import json
import os
import shlex
import subprocess
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from .paths import DAIMON_ROOT, DAIMON_RUNTIME, data_dir

# Los modelos multilingües de whisper.cpp (huggingface.co/ggerganov/whisper.cpp).
WHISPER_MODELS: dict[str, dict[str, object]] = {
    "base": {"label": "Base", "file": "ggml-base.bin", "size_mb": 148},
    "small": {"label": "Small", "file": "ggml-small.bin", "size_mb": 488},
    "medium": {"label": "Medium", "file": "ggml-medium.bin", "size_mb": 1533},
    "large-v3-turbo": {"label": "Large v3 Turbo", "file": "ggml-large-v3-turbo.bin", "size_mb": 1624},
}
DEFAULT_WHISPER_MODEL = "small"
_HF_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file}?download=true"


def whisper_dir() -> Path:
    override = os.environ.get("DAIMON_WHISPER_DIR")
    return Path(override) if override else Path.home() / "models" / "daimon" / "whisper"


def whisper_config() -> Path:
    override = os.environ.get("DAIMON_WHISPER_CONFIG")
    return Path(override) if override else DAIMON_RUNTIME / "whisper.env"


def model_path(model_id: str) -> Path:
    return whisper_dir() / str(WHISPER_MODELS[model_id]["file"])


def _model_of(path: str) -> str | None:
    """El id del modelo al que corresponde un archivo `ggml-*.bin`, si es uno conocido."""
    name = Path(path).name
    return next((mid for mid, spec in WHISPER_MODELS.items() if spec["file"] == name), None)


def chosen_model() -> str:
    """El modelo que el lanzador va a usar: el de `whisper.env`, o el de siempre.

    El lanzador hace `source` del archivo, así que se lee lo que bash aceptaría
    (`export`, sangría, comillas). Un archivo roto es "el de siempre", no un error:
    este valor se muestra en un panel y no puede tirar el endpoint.
    """
    try:
        text = whisper_config().read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return DEFAULT_WHISPER_MODEL
    for raw in text.splitlines():
        line = raw.strip().removeprefix("export ").lstrip()
        if not line.startswith("DAIMON_WHISPER_MODEL="):
            continue
        try:
            parts = shlex.split(line.split("=", 1)[1])
        except ValueError:  # comilla sin cerrar
            continue
        found = _model_of(parts[0]) if parts else None
        if found:
            return found
    return DEFAULT_WHISPER_MODEL


def running_file(proc: Path = Path("/proc")) -> str | None:
    """El archivo de modelo del `whisper-server` vivo (su `-m`); None si no corre."""
    try:
        entries = [entry for entry in proc.iterdir() if entry.name.isdigit()]
    except OSError:
        return None
    for entry in entries:
        try:
            argv = (entry / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue  # el proceso murió entre listar y leer
        args = [arg.decode("utf-8", "replace") for arg in argv if arg]
        if not args or Path(args[0]).name != "whisper-server":
            continue
        for flag, value in zip(args, args[1:], strict=False):
            if flag in ("-m", "--model"):
                return Path(value).name
    return None


def running_model(proc: Path = Path("/proc")) -> str | None:
    """El modelo conocido que está andando; None si no corre o corre con uno fuera de la tabla.

    Para distinguir esos dos casos está `running_file`.
    """
    name = running_file(proc)
    return _model_of(name) if name else None


@dataclass
class Download:
    state: str = "downloading"  # downloading | done | error
    received: int = 0
    total: int = 0
    error: str | None = None
    # Al terminar, dejar el modelo andando. Puede pedirse con la descarga ya en curso.
    activate: bool = False

    def percent(self) -> int:
        return int(self.received * 100 / self.total) if self.total else 0


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003 - firma de la stdlib
        return None


def _expected(url: str) -> tuple[str | None, int | None]:
    """El sha256 y el tamaño que Hugging Face publica para el archivo.

    Vienen en el 302 de `resolve/` (`X-Linked-Etag`, `X-Linked-Size`), antes de
    redirigir al CDN: por eso se pide sin seguir la redirección.
    """
    request = urllib.request.Request(url, method="HEAD")  # noqa: S310 - URL fija de HF
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=30) as response:
            headers = response.headers
    except urllib.error.HTTPError as redirect:
        headers = redirect.headers
    sha = (headers.get("X-Linked-Etag") or "").strip('"').lower()
    size = headers.get("X-Linked-Size")
    return (sha if len(sha) == 64 else None), (int(size) if size and size.isdigit() else None)


def _fetch(url: str, dest: Path, progress: Callable[[int, int], None]) -> None:
    """Baja `url` a `dest` y lo verifica; el archivo sólo aparece si llegó entero e íntegro.

    Raises:
        OSError: No hay hash publicado contra el que verificar, llegó incompleto,
            o el contenido no coincide. En los tres casos no queda nada en disco.
    """
    sha, total = _expected(url)
    if sha is None:
        raise OSError("no se pudo verificar la descarga: el servidor no publicó su hash")
    part = dest.with_suffix(dest.suffix + ".part")
    digest = hashlib.sha256()
    received = 0
    try:
        with urllib.request.urlopen(url, timeout=60) as response, part.open("wb") as out:  # noqa: S310 - URL fija de HF
            while chunk := response.read(1 << 20):
                out.write(chunk)
                digest.update(chunk)
                received += len(chunk)
                progress(received, total or 0)
        if total is not None and received != total:
            raise OSError(f"descarga incompleta: {received} de {total} bytes")
        if digest.hexdigest() != sha:
            raise OSError("el archivo descargado no coincide con el publicado")
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    part.replace(dest)


def _restart_whisper() -> None:
    """Reinicia sólo el oído con el lanzador, que es quien sabe cómo se arranca."""
    env = {key: value for key, value in os.environ.items() if key != "DAIMON_WHISPER_MODEL"}
    DAIMON_RUNTIME.mkdir(parents=True, exist_ok=True)
    with (DAIMON_RUNTIME / "whisper-restart.log").open("w", encoding="utf-8") as log:
        subprocess.run(  # noqa: S603 - comando fijo, sin entrada de la persona
            ["bash", str(DAIMON_ROOT / "scripts" / "daimon"), "restart-one", "whisper"],  # noqa: S607
            stdout=log,
            stderr=subprocess.STDOUT,
            env=env,
            timeout=180,
            check=True,
        )


class WhisperManager:
    """Instala modelos de Whisper y cambia el que usa el servidor."""

    def __init__(
        self,
        fetch: Callable[[str, Path, Callable[[int, int], None]], None] = _fetch,
        restart: Callable[[], None] = _restart_whisper,
        running: Callable[[], str | None] = running_model,
        running_file: Callable[[], str | None] = running_file,
    ) -> None:
        self._fetch = fetch
        self._restart = restart
        self._running = running
        self._running_file = running_file
        self._lock = threading.Lock()
        self._downloads: dict[str, Download] = {}
        self._restarting = False
        self._restart_error: str | None = None

    def state(self) -> dict[str, object]:
        with self._lock:
            downloads = dict(self._downloads)
            restarting, restart_error = self._restarting, self._restart_error
        models = []
        for model_id, spec in WHISPER_MODELS.items():
            download = downloads.get(model_id)
            models.append(
                {
                    "id": model_id,
                    "label": spec["label"],
                    "size_mb": spec["size_mb"],
                    "installed": model_path(model_id).is_file(),
                    "download": None
                    if download is None
                    else {"state": download.state, "percent": download.percent(), "error": download.error},
                }
            )
        return {
            "chosen": chosen_model(),
            "running": self._running(),
            # El archivo que usa el proceso vivo, sea o no de la tabla: sin esto, un
            # oído andando con otro modelo se leía como caído.
            "running_file": self._running_file(),
            "restarting": restarting,
            "restart_error": restart_error,
            "models": models,
        }

    def install(self, model_id: str, *, activate: bool = False) -> None:
        """Arranca la descarga en segundo plano. Sin efecto si ya se está bajando.

        Con `activate`, al terminar deja el modelo elegido y reinicia el oído: el
        "un clic" se cumple en el host aunque nadie esté mirando el panel. Un
        modelo ya instalado se activa directamente.

        Raises:
            KeyError: El modelo no es uno de `WHISPER_MODELS`.
            RuntimeError: Con `activate` y el modelo ya instalado, si hay un reinicio en curso.
        """
        spec = WHISPER_MODELS[model_id]
        dest = model_path(model_id)
        with self._lock:
            current = self._downloads.get(model_id)
            if current and current.state == "downloading":
                # Ya se está bajando: no se arranca otra, pero el pedido de activar vale.
                current.activate = current.activate or activate
                return
            installed = dest.is_file()
            if not installed:
                download = self._downloads[model_id] = Download(activate=activate)
        if installed:
            if activate:
                self.activate(model_id)
            return

        def progress(received: int, total: int) -> None:
            download.received, download.total = received, total

        def work() -> None:
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                self._fetch(_HF_URL.format(file=spec["file"]), dest, progress)
            except Exception as exc:  # noqa: BLE001 - el motivo va al panel
                download.state, download.error = "error", str(exc) or type(exc).__name__
                return
            download.state = "done"
            if not download.activate:
                return
            # Bajó bien; si lo que falla es activarlo, el error es del reinicio, no de la descarga.
            try:
                self.activate(model_id)
            except Exception as exc:  # noqa: BLE001 - el motivo va al panel
                with self._lock:
                    self._restart_error = (
                        f"{spec['label']} quedó instalado pero no se pudo activar: {str(exc) or type(exc).__name__}"
                    )

        threading.Thread(target=work, name=f"whisper-install-{model_id}", daemon=True).start()

    def activate(self, model_id: str) -> None:
        """Deja elegido el modelo y reinicia el oído en segundo plano.

        Raises:
            KeyError: El modelo no es uno de `WHISPER_MODELS`.
            FileNotFoundError: El modelo no está instalado.
            RuntimeError: Ya hay un reinicio en curso.
        """
        path = model_path(model_id)
        if not path.is_file():
            raise FileNotFoundError(model_id)
        with self._lock:
            if self._restarting:
                raise RuntimeError("restart in progress")
            self._restarting, self._restart_error = True, None
            # Un error de descarga de un intento anterior ya no es noticia.
            self._downloads = {k: v for k, v in self._downloads.items() if v.state != "error"}
        try:
            config = whisper_config()
            config.parent.mkdir(parents=True, exist_ok=True)
            config.write_text(
                "# Elegido en Cerebro → Modelos; lo lee scripts/daimon.\n"
                f"DAIMON_WHISPER_MODEL={shlex.quote(str(path))}\n",
                encoding="utf-8",
            )
        except OSError:
            # Sin esto la bandera quedaba arriba y todo cambio posterior daba 409.
            with self._lock:
                self._restarting = False
            raise

        def work() -> None:
            error = None
            try:
                self._restart()
            except Exception as exc:  # noqa: BLE001 - el motivo va al panel
                error = str(exc) or type(exc).__name__
            with self._lock:
                self._restarting = False
                # Sólo si falló: un reinicio que salió bien no borra el aviso de
                # una activación que chocó con él mientras corría.
                if error:
                    self._restart_error = error

        threading.Thread(target=work, name="whisper-restart", daemon=True).start()


# --- Local o nube: la vista, el oído y la voz ------------------------------ #
#
# Tres sentidos que pueden resolverse en la máquina o en un modelo de un
# proveedor conectado: con qué se ve una imagen (`vision`), con qué se
# transcribe el micrófono (`stt`) y con qué habla Daimon (`tts`). Mandar
# imágenes o audio afuera es una decisión de la persona: los tres nacen en
# local y sólo cambian si lo elige en Modelos.

LOCAL_VISION = "local"


def senses_config() -> Path:
    override = os.environ.get("DAIMON_SENSES_CONFIG")
    return Path(override) if override else data_dir() / "senses.json"


@dataclass(frozen=True)
class VisionRoute:
    """A dónde va un sentido: `local`, o una conexión y su modelo.

    Attributes:
        target: `local` o el id de una conexión.
        model: El modelo de esa conexión; None para el local.
        voice: Sólo para la voz: el nombre de voz que pide el proveedor.
    """

    target: str = LOCAL_VISION
    model: str | None = None
    voice: str | None = None

    @property
    def is_cloud(self) -> bool:
        return self.target != LOCAL_VISION

    def as_dict(self) -> dict[str, str | None]:
        data: dict[str, str | None] = {"target": self.target, "model": self.model}
        if self.voice:
            data["voice"] = self.voice
        return data


# El mismo dato sirve a los tres sentidos; el nombre viejo queda por la vista.
SenseRoute = VisionRoute


def sense_route(sense: str) -> SenseRoute:
    """La elección de un sentido. Un archivo ausente o ilegible es local: nunca nube por descarte."""
    try:
        raw = json.loads(senses_config().read_text(encoding="utf-8")).get(sense)
    except (OSError, ValueError, AttributeError):
        return SenseRoute()
    if not isinstance(raw, dict):
        return SenseRoute()
    target, model, voice = raw.get("target"), raw.get("model"), raw.get("voice")
    if not isinstance(target, str) or target == LOCAL_VISION:
        return SenseRoute()
    if not isinstance(model, str) or not model.strip():
        return SenseRoute()
    return SenseRoute(
        target=target,
        model=model.strip(),
        voice=voice.strip() if sense == "tts" and isinstance(voice, str) and voice.strip() else None,
    )


def save_sense_route(sense: str, route: SenseRoute) -> None:
    """Guarda la elección de un sentido sin tocar las de los otros."""
    path = senses_config()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    data[sense] = route.as_dict()
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


# El oído del teléfono: sin elegir nada sigue a la PC; puede tener su propio motor
# (el Whisper de la PC o un modelo de una conexión) y un respaldo para cuando la PC no contesta.
PHONE_STT = "stt_phone"
PHONE_STT_FALLBACK = "stt_phone_fallback"
PHONE_FOLLOWS_PC = "pc"
PHONE_FALLBACKS = ("none", "android")


def _read_senses() -> dict:
    try:
        data = json.loads(senses_config().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def phone_stt_route() -> SenseRoute | None:
    """El motor propio del teléfono, o None si sigue al de la PC (lo que pasa sin elegir nada)."""
    raw = _read_senses().get(PHONE_STT)
    if not isinstance(raw, dict) or raw.get("target") in (None, PHONE_FOLLOWS_PC):
        return None
    if raw.get("target") == LOCAL_VISION:
        return SenseRoute()
    route = sense_route(PHONE_STT)
    # Una nube a medio guardar (sin modelo) no se vuelve local en silencio: sigue a la PC.
    return route if route.is_cloud else None


def save_phone_stt_route(route: SenseRoute | None) -> None:
    """Guarda el motor del teléfono; None vuelve a seguir a la PC."""
    if route is None:
        _save_raw(PHONE_STT, {"target": PHONE_FOLLOWS_PC})
    else:
        save_sense_route(PHONE_STT, route)


def phone_stt_fallback() -> str:
    """Qué hace el dictado del teléfono si la PC no contesta: `none` (no dicta) o `android`."""
    value = _read_senses().get(PHONE_STT_FALLBACK)
    return value if value in PHONE_FALLBACKS else "none"


def save_phone_stt_fallback(value: str) -> None:
    if value not in PHONE_FALLBACKS:
        raise ValueError(f"respaldo desconocido: {value}")
    _save_raw(PHONE_STT_FALLBACK, value)


def _save_raw(key: str, value: object) -> None:
    path = senses_config()
    path.parent.mkdir(parents=True, exist_ok=True)
    data = _read_senses()
    data[key] = value
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def vision_route() -> VisionRoute:
    return sense_route("vision")


def save_vision_route(route: VisionRoute) -> None:
    save_sense_route("vision", route)
