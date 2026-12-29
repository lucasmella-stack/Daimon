"""«Conectate a AI/ML API con /ruta/al/archivo» desde la Charla (15/12/2026).

En Work la conexión la hace el agente con `conectar_proveedor`. En la Charla no hay agente que
elija herramientas: la dispara la palabra «conectate» (o «conectá», «conectar»), como al reloj o
a la calculadora, y del mensaje salen la API y la ruta del archivo con la clave. La clave no pasa
por el modelo: el host lee el archivo, la prueba contra `/models` y sólo le cuenta el resultado.

Las reglas son las de `provider_connect_tool`: sólo APIs conocidas, https, nada se guarda si la
clave no anda, y el texto que vuelve nunca trae la clave.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

from ..procesos import is_windows
from ..provider_connect_tool import KNOWN_APIS, ConnectError, ProviderConnector
from ..work_folders import own_folder, personal_dirs, windows_path
from .registry import Tool

NAME = "conectar_proveedor"

#: Cómo se nombra cada API en una charla, ya sin espacios, barras ni guiones.
_ALIASES = {"aiml": "aimlapi", "aimlapi": "aimlapi", "together": "together", "groq": "groq", "mistral": "mistral"}
#: El pedido: «conectate», «conectá», «conectar», «conectame»… (no «conexión» ni «conecta el bluetooth» sin API).
_ASK = re.compile(r"\bconect(?:a|á|ate|áte|ame|ar|alo)\b", re.IGNORECASE)
#: Las carpetas personales donde se busca la clave si el mensaje no da la ruta, y cómo se nombran.
_FOLDERS = {
    "Documentos": ("documentos", "documents"),
    "Descargas": ("descargas", "downloads"),
    "Escritorio": ("escritorio", "desktop"),
}
#: Nombres de archivo que pueden traer una clave escrita a mano.
_KEY_SUFFIXES = {".txt", ".key", ""}
#: Una ruta escrita en el mensaje: absoluta o desde la carpeta personal.
_PATH = re.compile(r"(?<![\w/])(~?/[^\s\"'«»`]+)")


def find_api(text: str) -> str | None:
    """La API conocida que nombra el mensaje, o None."""
    flat = re.sub(r"[\s/\-_.]", "", text.lower())
    return next((api for alias, api in _ALIASES.items() if alias in flat), None)


def find_key_path(text: str) -> Path | None:
    """La primera ruta del mensaje, sin el punto final de la oración."""
    if is_windows() and (on_windows := windows_path(text)):
        return on_windows
    match = _PATH.search(text)
    if match is None:
        return None
    return Path(match.group(1).rstrip(".,;:)")).expanduser()


def find_key_file(text: str, api: str, home: Path) -> Path:
    """Sin ruta en el mensaje: el archivo de la carpeta personal cuyo nombre nombra a la API.

    «revisá Documentos, está en un archivo de texto»: se busca por el nombre del
    archivo, sin abrir ninguno, en las carpetas que nombra el mensaje (o en las tres si no nombra
    ninguna). Sólo el primer nivel; con dos candidatos se pregunta cuál, no se elige.
    """
    lowered = text.lower()
    named = [folder for folder, words in _FOLDERS.items() if any(word in lowered for word in words)]
    names = {alias for alias, target in _ALIASES.items() if target == api}
    personal = personal_dirs(None if home == Path.home() else home)
    found: list[Path] = []
    for folder in named or list(_FOLDERS):
        base = own_folder(folder.lower(), personal, home.resolve())
        if base is None:
            continue
        for entry in sorted(base.iterdir()):
            flat = re.sub(r"[\s/\-_.]", "", entry.stem.lower())
            if entry.is_file() and entry.suffix.lower() in _KEY_SUFFIXES and any(name in flat for name in names):
                found.append(entry)
    where = ", ".join(named or _FOLDERS)
    example = r"C:\Users\vos\clave.txt" if is_windows() else "/home/vos/clave.txt"
    if not found:
        raise ConnectError(
            f"falta la ruta del archivo con la clave: en {where} no hay un archivo con «{api}» en el nombre "
            f"(pasame la ruta, por ejemplo {example}; la clave misma no la pegues en la charla)"
        )
    if len(found) > 1:
        raise ConnectError(f"encontré varios archivos que pueden ser: {', '.join(p.name for p in found)}; decime cuál")
    return found[0]


def _say(result: dict) -> str:
    if result.get("ok"):
        return f"Resultado de conectar la API (dato del sistema, decíselo a la persona tal cual): {result['said']}"
    return (
        "No se conectó ninguna API. Explicale a la persona el motivo con estas palabras y no inventes otro: "
        f"{result['said']}"
    )


def build_connect_tool(
    connector: ProviderConnector | Callable[[], ProviderConnector | None], home: Path | None = None
) -> Tool:
    """La herramienta de la Charla. `connector` puede ser una fábrica (el store se arma después).

    `home` es la carpeta personal donde se busca la clave si el mensaje no da la ruta.
    """

    def run(params: dict) -> dict:
        text = str(params.get("query") or "")
        live = connector() if callable(connector) and not isinstance(connector, ProviderConnector) else connector
        api = find_api(text)
        path = find_key_path(text)
        try:
            if live is None:
                raise ConnectError("este Daimon no tiene dónde guardar conexiones")
            if api is None:
                raise ConnectError(
                    f"desde la charla conecto {', '.join(sorted(KNOWN_APIS))}; otra API se conecta en Cerebro → Conexiones"
                )
            if path is None:
                path = find_key_file(text, api, home or Path.home())
            if not path.is_file():
                raise ConnectError(f"no encuentro el archivo {path}")
            return {"ok": True, "said": live.connect(api=api, key_path=path)}
        except ConnectError as exc:
            return {"ok": False, "said": str(exc)}

    def detect(text: str) -> dict | None:
        # Sólo con el pedido Y una API conocida: «¿cómo se conecta el bluetooth?» sigue de charla.
        if _ASK.search(text) is None or find_api(text) is None:
            return None
        return run({"query": text})

    return Tool(
        name=NAME,
        description="Conecta una API de modelos conocida a partir del archivo con su clave.",
        parameters={"properties": {"query": {"type": "string"}}, "required": ["query"]},
        executor=run,
        detect=detect,
        say=_say,
    )
