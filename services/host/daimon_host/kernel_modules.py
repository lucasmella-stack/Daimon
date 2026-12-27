"""Módulos del Cerebro: cuáles se pueden usar y cómo se crea uno nuevo.

El chat elige solo qué módulo le sirve a cada pregunta (host-rs
`/v1/spore/knowledge`, por palabras clave). El interruptor del panel decide si
puede usarlo: un módulo apagado nunca entra al turno, ni en local ni en la nube.
Antes el interruptor sólo precargaba el estado nativo en el slot y el chat
usaba el módulo igual (medido el 27/9/2026: con `active=[]` los turnos salían
por KV).

Lo apagado se guarda en `kernel-modules.json`, junto a `host.json`. Por defecto
está todo encendido, que es lo que el chat hacía siempre.

Un módulo nuevo es un `spore.toml` en `spores/private/<id>/`, la carpeta que
host-rs ya escanea y que no se versiona. host-rs lo toma con
`POST /v1/spores/reload`, sin reiniciar. Entra por texto (desde el 5/11 no hay
estados KV precompilados).
"""

from __future__ import annotations

import json
import logging
import re
import threading
import tomllib
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from .config import default_config_path
from .json_store import write_json

logger = logging.getLogger(__name__)

PUBLIC_DIR = "public"
PRIVATE_DIR = "private"

MAX_KEYWORDS = 20
MAX_KEYWORD_CHARS = 60
MIN_CONTENT_CHARS = 40
# ~6k tokens (4 caracteres por token). El manual entra entero en cada turno que
# nombra una palabra clave, y el contexto local es de 16k tokens
# (`scripts/start-llm.sh`, N_CTX=16384): con el límite de antes (200k, ~50k
# tokens) un solo módulo llenaba la ventana. El spore público más grande pesa
# 6,4 KB. El panel lo copia en `app/kernel/modules.ts` y un test ata las dos.
MAX_CONTENT_CHARS = 24_000

_MODULE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
#: Un tema es una palabra corta en minúsculas; cuáles existen lo sabe el panel, que es quien agrupa.
_THEME = re.compile(r"^[a-z]{2,20}$")
_lock = threading.Lock()


class ModuleError(ValueError):
    """Un pedido de módulo inválido; el mensaje es el que lee la persona."""


class PrefsFileError(RuntimeError):
    """`kernel-modules.json` existe pero no se puede leer; el mensaje dice dónde está."""


def prefs_path() -> Path:
    """Dónde se guarda qué módulos están apagados."""
    return default_config_path().parent / "kernel-modules.json"


def _read_disabled(path: Path) -> frozenset[str]:
    """Lee los módulos apagados sin perdonar nada.

    Raises:
        PrefsFileError: El archivo existe y no se puede leer, no es JSON, o no
            tiene la forma `{"disabled": ["id", ...]}`.
    """
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return frozenset()
    except (OSError, UnicodeDecodeError) as exc:
        raise PrefsFileError(f"No se pudo leer {path}: {exc}") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise PrefsFileError(f"{path} está roto (no es JSON: {exc}).") from exc
    if not isinstance(data, dict):
        raise PrefsFileError(f'{path} está roto: se esperaba un objeto con "disabled".')
    disabled = data.get("disabled", [])
    if not isinstance(disabled, list) or not all(isinstance(item, str) for item in disabled):
        raise PrefsFileError(f'{path} está roto: "disabled" tiene que ser una lista de ids.')
    # Los de fábrica que la persona borró: apagados y además fuera de la lista.
    return frozenset(disabled) | _removed_in(data, path)


def _removed_in(data: dict, path: Path) -> frozenset[str]:
    removed = data.get("removed", [])
    if not isinstance(removed, list) or not all(isinstance(item, str) for item in removed):
        raise PrefsFileError(f'{path} está roto: "removed" tiene que ser una lista de ids.')
    return frozenset(removed)


def removed_modules(path: Path | None = None) -> frozenset[str]:
    """Los módulos de fábrica que la persona borró: no se listan ni se usan."""
    target = path or prefs_path()
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        return _removed_in(data, target) if isinstance(data, dict) else frozenset()
    except FileNotFoundError:
        return frozenset()
    except (OSError, ValueError, PrefsFileError) as exc:
        # Sin el archivo no hay nada borrado; con el archivo roto sí puede haberlo, y se avisa:
        # los de fábrica que la persona borró vuelven a listarse hasta que lo arregle.
        logger.warning("módulos: no se pudo leer qué módulos están borrados (%s): %s", target, exc)
        return frozenset()


def prefs_problem(path: Path | None = None) -> str | None:
    """Qué tiene roto `kernel-modules.json`, para decirlo en el panel; `None` si se lee bien.

    Con el archivo roto el chat vuelve a usar todos los módulos, también los que la persona
    había apagado o borrado. Un aviso sólo en el log no lo ve nadie.
    """
    try:
        _read_disabled(path or prefs_path())
    except PrefsFileError as exc:
        return str(exc)
    return None


def default_spores_root() -> Path:
    """Donde host-rs lee los módulos en un checkout: `services/host-rs/spores`."""
    return Path(__file__).resolve().parents[3] / "services" / "host-rs" / "spores"


def is_person_made(module_id: str, spores_root: Path | None = None) -> bool:
    """Si el módulo lo cargó la persona (vive en `private/`) y no vino con Daimon."""
    if not _MODULE_ID.match(module_id):
        return False
    return ((spores_root or default_spores_root()) / PRIVATE_DIR / module_id / "spore.toml").is_file()


def disabled_modules(path: Path | None = None) -> frozenset[str]:
    """Los ids de los módulos apagados, para el chat y el panel.

    Un archivo roto cuenta como vacío (todo encendido, lo que el chat hacía
    siempre) para que un JSON mal editado no deje al chat sin módulos, pero se
    loguea: nada lo arregla solo.
    """
    try:
        return _read_disabled(path or prefs_path())
    except PrefsFileError as exc:
        logger.warning("módulos: %s Se usan todos hasta que se arregle.", exc)
        return frozenset()


def set_module_enabled(module_id: str, enabled: bool, path: Path | None = None) -> frozenset[str]:
    """Enciende o apaga un módulo y devuelve el conjunto apagado resultante.

    Raises:
        PrefsFileError: El archivo existe y está roto. No se pisa: reescribirlo
            borraría los módulos que la persona había apagado.
    """
    target = path or prefs_path()
    with _lock:
        removed = removed_modules(target)
        disabled = set(_read_disabled(target)) - removed
        if enabled:
            disabled.discard(module_id)
        else:
            disabled.add(module_id)
        _write_prefs(target, disabled, removed)
        return frozenset(disabled | removed)


def _write_prefs(target: Path, disabled: set[str] | frozenset[str], removed: set[str] | frozenset[str]) -> None:
    data: dict[str, list[str]] = {"disabled": sorted(disabled)}
    if removed:
        data["removed"] = sorted(removed)
    write_json(target, data)


#: Los que no se pueden borrar: sin ellos Daimon no sabe hablar de sí mismo ni usar sus herramientas.
INDISPENSABLE = frozenset({"daimon"})
INDISPENSABLE_PREFIX = "toolcalling_"


def is_removable(module_id: str) -> bool:
    return module_id not in INDISPENSABLE and not module_id.startswith(INDISPENSABLE_PREFIX)


def remove_module(spores_root: Path, module_id: str, path: Path | None = None) -> str:
    """Borra un módulo. Devuelve `"deleted"` (uno creado desde el panel: se va del disco) o
    `"hidden"` (uno de fábrica: queda en el repo, pero no se lista ni se usa hasta restaurarlo).

    Raises:
        ModuleError: No existe, o es de los indispensables.
        PrefsFileError: El archivo de preferencias está roto (no se pisa).
    """
    import shutil

    if not is_removable(module_id):
        raise ModuleError("Ese módulo es indispensable: sin él Daimon no funciona bien.")
    spores = read_spores(spores_root)
    target = path or prefs_path()
    with _lock:
        own = spores_root / PRIVATE_DIR / module_id
        if _MODULE_ID.match(module_id) and (own / "spore.toml").is_file():
            # Las preferencias se leen ANTES de borrar: si el archivo está roto esto falla, y la
            # carpeta no puede irse del disco mientras a la persona se le dice que no se pudo.
            disabled = set(_read_disabled(target))
            removed = removed_modules(target)
            shutil.rmtree(own)
            # Si estaba apagado, la marca no tiene que quedar para uno nuevo con el mismo nombre.
            _write_prefs(target, disabled - removed - {module_id}, removed)
            return "deleted"
        if module_id not in spores:
            raise ModuleError(f"No existe el módulo {module_id}.")
        removed = set(removed_modules(target)) | {module_id}
        _write_prefs(target, set(_read_disabled(target)) - removed, removed)
        return "hidden"


def restore_removed(path: Path | None = None) -> int:
    """Devuelve a la lista todos los módulos de fábrica borrados. Cuántos eran."""
    target = path or prefs_path()
    with _lock:
        removed = removed_modules(target)
        if removed:
            _write_prefs(target, set(_read_disabled(target)) - removed, frozenset())
        return len(removed)


@dataclass(frozen=True)
class SporeInfo:
    """Lo que el panel necesita de un `spore.toml`."""

    module_id: str
    keywords: list[str]
    content_chars: int
    origin: str
    #: El `domain` del manifiesto («web/frontend/react»): de ahí saca el panel el tema del módulo.
    path: str = ""


def _manifests(spores_root: Path) -> list[tuple[str, Path, dict]]:
    """Cada `spore.toml` legible de `public/` y `private/`: (origen, ruta, datos).

    Uno ilegible se saltea — host-rs tampoco lo carga — pero se loguea con la
    ruta y el error: si no, un módulo roto desaparece del panel sin que nada
    diga por qué.
    """
    found: list[tuple[str, Path, dict]] = []
    for origin in (PUBLIC_DIR, PRIVATE_DIR):
        base = spores_root / origin
        if not base.is_dir():
            continue
        for manifest in sorted(base.glob("*/spore.toml")):
            try:
                data = tomllib.loads(manifest.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as exc:
                logger.warning("módulos: %s no se puede leer, se saltea: %s", manifest, exc)
                continue
            found.append((origin, manifest, data))
    return found


def read_spores(spores_root: Path) -> dict[str, SporeInfo]:
    """Los módulos de conocimiento que host-rs puede elegir, por id.

    Un `spore.toml` ilegible no se lista: host-rs tampoco lo carga, así que
    listarlo sería prometer un módulo que el chat nunca usa.
    """
    found: dict[str, SporeInfo] = {}
    for origin, manifest, data in _manifests(spores_root):
        if (data.get("execution") or {}).get("mode") != "knowledge":
            continue
        name = (data.get("manifest") or {}).get("name") or manifest.parent.name
        keywords = (data.get("routing") or {}).get("keywords") or []
        content = (data.get("knowledge") or {}).get("content") or ""
        found[name] = SporeInfo(
            module_id=name,
            keywords=[k for k in keywords if isinstance(k, str)],
            content_chars=len(content),
            origin=origin,
            path=str((data.get("manifest") or {}).get("domain") or ""),
        )
    return found


def _name_taken(spores_root: Path, module_id: str) -> bool:
    """Si ya hay un spore con ese id, de cualquier modo y en cualquier carpeta.

    No alcanza con `read_spores`, que sólo ve los de conocimiento: host-rs
    busca por `manifest.name` y escanea `private/` antes que `public/`, así que
    un privado "git" le ganaría al `git` público determinista. Tampoco se pisa
    una carpeta que ya existe, aunque su `spore.toml` esté roto o falte.
    """
    if any((spores_root / origin / module_id).exists() for origin in (PUBLIC_DIR, PRIVATE_DIR)):
        return True
    return any(
        (data.get("manifest") or {}).get("name") == module_id for _origin, _path, data in _manifests(spores_root)
    )


def module_id_for(name: str) -> str:
    """El id de wire de un nombre visible: minúsculas, sin tildes, con guiones."""
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")


def _clean_keywords(keywords: list[str]) -> list[str]:
    cleaned: list[str] = []
    for keyword in keywords:
        word = keyword.strip().lower()
        if not word or word in cleaned:
            continue
        if len(word) > MAX_KEYWORD_CHARS:
            raise ModuleError(f"La palabra clave «{word[:20]}…» es demasiado larga.")
        cleaned.append(word)
    if not cleaned:
        raise ModuleError("Poné al menos una palabra clave: es lo que hace que el chat lo use.")
    if len(cleaned) > MAX_KEYWORDS:
        raise ModuleError(f"Como mucho {MAX_KEYWORDS} palabras clave.")
    return cleaned


def _toml_string(value: str) -> str:
    """Un string básico de TOML que siempre se puede leer.

    `json.dumps` escapa comillas, barras y los controles hasta U+001F con
    escapes que TOML también acepta. Le falta DEL (U+007F), que JSON deja
    crudo y TOML prohíbe. No se usa `ensure_ascii=True`: parte los caracteres
    fuera del plano básico (un emoji) en pares `\\ud83d\\ude00`, y TOML rechaza
    los surrogates sueltos.
    """
    return json.dumps(value, ensure_ascii=False).replace("\x7f", "\\u007f")


def _comment_text(value: str) -> str:
    """El nombre para un comentario: una línea, sin caracteres de control.

    Un salto de línea metería claves sueltas en el TOML, y TOML no acepta
    controles en un comentario: en los dos casos host-rs no lo cargaría.
    """
    visible = "".join(ch for ch in value if unicodedata.category(ch) != "Cc")
    return " ".join(visible.split())


def _spore_toml(module_id: str, name: str, keywords: list[str], content: str, theme: str = "") -> str:
    # El tema que eligió la persona va en el dominio: «custom/web/mi-lib». Sin tema, «custom/mi-lib».
    domain = f"custom/{theme}/{module_id}" if theme else f"custom/{module_id}"
    keyword_list = ", ".join(_toml_string(word) for word in keywords)
    return "\n".join(
        [
            f"# Módulo creado desde el panel: {_comment_text(name)}",
            "[manifest]",
            f"name = {_toml_string(module_id)}",
            f"domain = {_toml_string(domain)}",
            'version = "0.1.0"',
            'visibility = "private"',
            "needs_neural = false",
            "",
            "[routing]",
            f"trie_path = {_toml_string(f'knowledge/{module_id}')}",
            f"keywords = [{keyword_list}]",
            "",
            "[execution]",
            'mode = "knowledge"',
            "",
            "[knowledge]",
            f"content = {_toml_string(content)}",
            "",
        ]
    )


def create_module(spores_root: Path, name: str, keywords: list[str], content: str, theme: str = "") -> Path:
    """Escribe un módulo nuevo en `spores/private/<id>/spore.toml`.

    Args:
        spores_root: La carpeta de spores de host-rs (la que tiene `public/`).
        name: Lo que escribió la persona; de acá sale el id, que es lo que el
            panel muestra y con lo que el chat lo nombra.
        keywords: Palabras que, en la pregunta, hacen que el chat lo use.
        content: El manual que el chat recibe cuando lo usa.
        theme: El grupo del panel donde se lo creó («web», «python»…), o vacío.

    Returns:
        La ruta del `spore.toml` escrito.

    Raises:
        ModuleError: Nombre inválido o ya usado por otro spore, sin palabras
            clave, manual vacío o demasiado largo, tema mal escrito, o texto que
            no se puede guardar en UTF-8. Todo se valida antes de tocar el disco.
    """
    module_id = module_id_for(name)
    if theme and not _THEME.match(theme):
        raise ModuleError("Ese tema no existe.")
    if not _MODULE_ID.match(module_id):
        raise ModuleError("El nombre tiene que tener entre 2 y 40 letras o números.")
    text = content.strip()
    if len(text) < MIN_CONTENT_CHARS:
        raise ModuleError("El manual es demasiado corto para enseñarle algo al modelo.")
    if len(text) > MAX_CONTENT_CHARS:
        raise ModuleError("El manual es demasiado largo: partilo en varios módulos.")
    words = _clean_keywords(keywords)
    try:
        # Un surrogate suelto (un emoji partido al pegar) no existe en UTF-8:
        # sin esto el error salía de `write_text`, con la carpeta ya creada.
        payload = _spore_toml(module_id, name.strip(), words, text, theme).encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ModuleError("El texto tiene un carácter inválido (quizá un emoji cortado al pegar).") from exc
    with _lock:
        if _name_taken(spores_root, module_id):
            raise ModuleError(f"Ya hay un módulo que se llama {module_id}.")
        target = spores_root / PRIVATE_DIR / module_id / "spore.toml"
        target.parent.mkdir(parents=True)
        target.write_bytes(payload)
    return target
