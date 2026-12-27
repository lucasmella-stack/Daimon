"""Las apps del escritorio, mapeadas: abrir una por su nombre sin mirar la pantalla.

«le pedí que abriera Chrome y se quedó tildado ahí dando vueltas». Pidió un enfoque
híbrido, como los bots de las empresas que siguen un flujo y usan la IA de respaldo: lo que está en la
compu se mapea y se abre directo, y el modelo con la pantalla queda para lo que no está mapeado.

El mapa son los lanzadores `.desktop` del escritorio (los mismos que muestra GNOME). Un pedido que es sólo
«abrí X» con una app clara se abre sin llamar al modelo (`open_request`); el modelo, además, tiene la
herramienta `open` para lo que se le pida en medio de otra tarea.
"""

from __future__ import annotations

import asyncio
import configparser
import functools
import gettext
import json
import logging
import os
import re
import tempfile
import unicodedata
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger("daimon-host.hablationx")

#: Nombres que la gente usa y el lanzador no trae (Chromium no se llama «Chrome» en ningún lado).
ALIASES = {
    "chrome": ("google chrome", "chromium"),
    "google chrome": ("google chrome", "chromium"),
    "el navegador de google": ("google chrome", "chromium"),
    # «Abrí Google» con Chrome instalado es el navegador, como antes de que «google» fuera un sitio (20/12).
    "google": ("google chrome", "chromium"),
    "code": ("visual studio code",),
    "explorador de archivos": ("archivos",),
    "el explorador de archivos": ("archivos",),
    "carpetas": ("archivos",),
}

#: Sitios que se piden por su nombre. «entrá a YouTube» abrió DL-YOUTUBE, un programa con
#: «youtube» entre sus palabras clave, y después se quedó dando vueltas. Un sitio va al navegador.
SITES = {
    "youtube": "https://www.youtube.com",
    "gmail": "https://mail.google.com",
    "el correo": "https://mail.google.com",
    "google": "https://www.google.com",
    "google drive": "https://drive.google.com",
    "drive": "https://drive.google.com",
    "google docs": "https://docs.google.com",
    "google maps": "https://maps.google.com",
    "maps": "https://maps.google.com",
    "google calendar": "https://calendar.google.com",
    "github": "https://github.com",
    "wikipedia": "https://es.wikipedia.org",
    "whatsapp": "https://web.whatsapp.com",
    "whatsapp web": "https://web.whatsapp.com",
    "chatgpt": "https://chatgpt.com",
    "netflix": "https://www.netflix.com",
    "spotify": "https://open.spotify.com",
    "instagram": "https://www.instagram.com",
    "facebook": "https://www.facebook.com",
    "twitter": "https://x.com",
    "linkedin": "https://www.linkedin.com",
    "reddit": "https://www.reddit.com",
    "twitch": "https://www.twitch.tv",
    "amazon": "https://www.amazon.es",
    "mercado libre": "https://www.mercadolibre.com.ar",
    "mercadolibre": "https://www.mercadolibre.com.ar",
}
_SITE_FILLER = re.compile(r"^(?:la\s+)?(?:pagina|web|sitio|pagina web)\s+(?:de\s+)?")
_DOMAIN = re.compile(r"^(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(/\S*)?$", re.IGNORECASE)


def site_url(name: str) -> str | None:
    """La dirección de un sitio pedido por su nombre («youtube») o escrito («lanacion.com.ar»); None si no es uno."""
    plain = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode().strip()
    plain = re.sub(r"\s+", " ", plain)
    domain = _DOMAIN.match(plain)
    if domain:
        # El dominio no distingue mayúsculas; el camino sí (un id de video en minúsculas no existe).
        return f"https://{domain.group(1).lower()}{domain.group(2) or ''}"
    plain = plain.lower()
    plain = _SITE_FILLER.sub("", normalize(plain))
    return SITES.get(plain)


def unknown_domain(name: str) -> str | None:
    """El dominio si lo pedido es una dirección escrita que no es de un sitio conocido; None si no lo es."""
    plain = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode().strip()
    match = _DOMAIN.match(plain)
    if not match:
        return None
    domain = match.group(1).lower().removeprefix("www.")
    known = {urllib.parse.urlsplit(url).hostname.removeprefix("www.") for url in SITES.values()}
    return None if domain in known else domain


#: Dónde busca cada sitio: «buscá gatos en YouTube» es su página de resultados, sin mirar la pantalla. Lucas
#: (19/12): «entrá a YouTube y buscá música para programar» llevó 7 vueltas del modelo y no terminó.
SEARCHES = {
    "youtube": "https://www.youtube.com/results?search_query={}",
    "google": "https://www.google.com/search?q={}",
    "wikipedia": "https://es.wikipedia.org/w/index.php?search={}",
    "github": "https://github.com/search?q={}",
    "mercado libre": "https://listado.mercadolibre.com.ar/{}",
    "mercadolibre": "https://listado.mercadolibre.com.ar/{}",
    "amazon": "https://www.amazon.es/s?k={}",
    "spotify": "https://open.spotify.com/search/{}",
}
#: Cómo se nombra cada sitio al contarle a la persona lo que se hizo.
SITE_NAMES = {
    "youtube": "YouTube",
    "github": "GitHub",
    "mercado libre": "Mercado Libre",
    "mercadolibre": "Mercado Libre",
}
_SEARCH_VERB = r"(?:busca|buscame|buscar|pone|poneme|pon)"
_OPEN_VERB = r"(?:abri|abrime|abre|entra|entrame|anda|ir|ve|navega|ingresa|metete)(?:\s+(?:a|al|en))?"
#: Después de abrir, sólo «buscá»: «entrá a YouTube y poné el primer video» es elegir en la pantalla.
_FIND_VERB = r"(?:busca|buscame|buscar)"
#: En lo buscado puede haber «para» o «con» («música para programar»); otra tarea se encadena con «y» o «después».
_MORE_TASKS = re.compile(r"\b(?:y|despues|luego|entonces)\b|[,;:]")
_SEARCH_IN = re.compile(rf"^{_SEARCH_VERB}\s+(?P<query>.+?)\s+en\s+(?:el\s+|la\s+)?(?P<site>[a-z ]+)$")
_OPEN_THEN_SEARCH = re.compile(
    rf"^{_OPEN_VERB}\s+(?:el\s+|la\s+)?(?P<site>[a-z ]+?)\s+y\s+(?:despues\s+|luego\s+)?{_FIND_VERB}\s+(?P<query>.+)$"
)


@dataclass(frozen=True)
class Search:
    """Buscar algo en un sitio conocido: qué, dónde y su página de resultados."""

    site: str
    query: str
    url: str


def tidy_request(text: str) -> str:
    """El pedido normalizado sin la puntuación que Whisper pone en las pausas: «…de Chrome, y buscá…», «…buscá
    gatos...». Con ella el camino rápido no reconocía nada y el pedido iba al modelo (19/12)."""
    plain = _LEAD.sub("", normalize(text))
    plain = re.sub(rf"\s*,\s*(?={_FIND_VERB}\b)", " y ", plain)
    plain = re.sub(r"\s*,\s*(?=(?:y|en|con|de|del)\b)", " ", plain)
    plain = re.sub(r"[\s.,;:]+$", "", plain)
    plain = re.sub(r"[\s,]+(?:por favor|porfa)$", "", plain)
    return re.sub(r"[\s.,;:]+$", "", plain)


def search_url(site: str, query: str) -> str | None:
    """La página de resultados de `query` en un sitio con buscador conocido; None si no se sabe buscar ahí."""
    template = SEARCHES.get(normalize(site).strip())
    if template is None or not query.strip():
        return None
    return template.format(urllib.parse.quote_plus(query.strip()))


def search_parts(text: str) -> Search | None:
    """La búsqueda si el pedido es sólo buscar algo en un sitio conocido; None si es otra cosa."""
    plain = _LEAD.sub("", tidy_request(text))
    match = _SEARCH_IN.match(plain) or _OPEN_THEN_SEARCH.match(plain)
    if not match:
        return None
    site, query = match.group("site").strip(), match.group("query").strip()
    template = SEARCHES.get(site)
    if template is None or not query or _MORE_TASKS.search(query):
        return None
    return Search(site=site, query=query, url=template.format(urllib.parse.quote_plus(query)))


def search_request(text: str) -> str | None:
    """La página de resultados si el pedido es sólo buscar algo en un sitio conocido."""
    found = search_parts(text)
    return found.url if found else None


#: Lo que se dice de más alrededor del nombre: «abrime EL navegador POR FAVOR».
_FILLER = re.compile(r"^(?:el|la|los|las|un|una|mi|app|aplicacion|programa)\s+|\s+(?:por favor|porfa|ya|dale)$")
_LEAD = re.compile(r"^(?:(?:daimon|che|dale|bueno|ok|hola)[\s,]+)+")
_ASK = re.compile(
    r"^(?:(?:me\s+)?(?:podes|podrias|puedes|queres)\s+)?"
    r"(?:abri|abrime|abre|abrir|abrirme|abris|lanza|lanzame|lanzar|ejecuta|ejecutame|ejecutar|inicia|iniciar|"
    r"arranca|arrancame|open|launch|"
    r"(?:entra|entrame|entrar|anda|andate|ir|ve|navega|ingresa|metete)\s+(?:a|al|en))\s+(?P<app>.+)$"
)
#: Señales de que el pedido es más que abrir: eso lo piensa el modelo.
_MORE = re.compile(r"\b(?:y|en|con|para|que|despues|luego|entonces)\b|[,;:]")


def normalize(text: str) -> str:
    """Minúsculas, sin tildes ni signos sueltos: «¿Podés abrir Firefox?» → «podes abrir firefox»."""
    plain = unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode()
    plain = re.sub(r"[¿?¡!\"'«»]|\.(?=\s|$)", " ", plain.lower())
    return re.sub(r"\s+", " ", plain).strip()


def open_request(text: str) -> str | None:
    """El nombre de la app si el pedido es sólo «abrí X»; None si pide algo más (eso va al modelo)."""
    plain = _LEAD.sub("", normalize(text))
    match = _ASK.match(plain)
    if not match:
        return None
    wanted = match.group("app")
    previous = None
    while previous != wanted:
        previous = wanted
        wanted = _FILLER.sub("", wanted).strip()
    if not wanted or _MORE.search(wanted):
        return None
    return wanted


@dataclass(frozen=True)
class App:
    """Una app del escritorio: su id de lanzador, su nombre a mostrar y cómo se la puede nombrar."""

    id: str
    name: str
    names: tuple[str, ...]
    keywords: tuple[str, ...]
    path: Path


def default_dirs() -> list[Path]:
    """Las carpetas de lanzadores, en el orden en que el escritorio las busca (la del usuario gana)."""
    data_home = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    data_dirs = (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":")
    extra = ["/var/lib/snapd/desktop", "/var/lib/flatpak/exports/share", str(data_home / "flatpak/exports/share")]
    seen: list[Path] = []
    for base in [str(data_home), *data_dirs, *extra]:
        if not base:
            continue
        folder = Path(base) / "applications"
        if folder not in seen:
            seen.append(folder)
    return seen


#: Dónde están las traducciones de GNOME: «Files» es «Archivos» recién después de pasar por gettext.
LOCALE_DIRS = ("/usr/share/locale-langpack", "/usr/share/locale")


def _languages() -> list[str]:
    wanted = [part for part in (os.environ.get("LANGUAGE") or "").split(":") if part]
    lang = (os.environ.get("LANG") or "").split(".")[0]
    return [*wanted, *([lang] if lang else []), "es_AR", "es_ES", "es"]


#: Un dominio de traducción es un nombre, no una ruta: «../» no sale a buscar otro archivo.
_SAFE_DOMAIN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")


@functools.lru_cache(maxsize=256)
def _translator(domain: str) -> gettext.NullTranslations | None:
    for folder in LOCALE_DIRS:
        try:
            return gettext.translation(domain, localedir=folder, languages=_languages())
        except OSError:
            continue
    return None


def _localized(entry: configparser.SectionProxy, key: str) -> list[str]:
    """El valor en castellano primero (el del archivo o el de las traducciones del sistema), y el original."""
    original = entry.get(key)
    values = [entry.get(f"{key}[es_AR]"), entry.get(f"{key}[es]")]
    domain = entry.get("X-GNOME-Gettext-Domain") or entry.get("X-Ubuntu-Gettext-Domain")
    if original and domain and _SAFE_DOMAIN.match(domain.strip()) and ".." not in domain:
        translator = _translator(domain.strip())
        if translator is not None:
            values.append(translator.gettext(original))
    values.append(original)
    return list(dict.fromkeys(value.strip() for value in values if value and value.strip()))


def _parse(path: Path) -> App | None:
    parser = configparser.ConfigParser(interpolation=None, strict=False)
    parser.optionxform = str  # type: ignore[assignment,method-assign]
    try:
        # `parser.read` se traga lo ilegible y devuelve vacío: se lee a mano para que quede en el log.
        parser.read_string(path.read_text(encoding="utf-8"), source=str(path))
    except (configparser.Error, UnicodeDecodeError, OSError) as exc:
        logger.warning("hablationx: lanzador ilegible %s: %s", path, exc)
        return None
    if "Desktop Entry" not in parser:
        return None
    entry = parser["Desktop Entry"]
    if entry.get("Type", "Application") != "Application":
        return None
    if entry.get("NoDisplay", "").lower() == "true" or entry.get("Hidden", "").lower() == "true":
        return None
    names = _localized(entry, "Name")
    command = (entry.get("Exec") or "").strip()
    # Snap deja lanzadores señuelo que no abren nada (`Exec=/usr/bin/false`): duplicaban Chromium.
    if not names or not command or command.split()[0] in {"false", "/usr/bin/false", "/bin/false"}:
        return None
    generic = _localized(entry, "GenericName")
    keywords = [word for value in _localized(entry, "Keywords") for word in value.split(";") if word.strip()]
    return App(
        id=path.stem,
        name=names[0],
        names=tuple(dict.fromkeys(normalize(name) for name in names)),
        keywords=tuple(dict.fromkeys(normalize(word) for word in [*generic, *keywords])),
        path=path,
    )


def load_apps(dirs: list[Path] | None = None) -> list[App]:
    """Las apps que se ven en el escritorio; si un id se repite, gana la carpeta que va primero."""
    apps: dict[str, App] = {}
    for folder in dirs if dirs is not None else default_dirs():
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.desktop")):
            if path.stem in apps:
                continue
            app = _parse(path)
            if app is not None:
                apps[app.id] = app
    return list(apps.values())


def _score(app: App, query: str) -> int:
    if query in app.names:
        return 4
    # El comienzo de un nombre o de una palabra clave pesa igual: «navegador» es «Navegador web Firefox» y también
    # el «Navegador web» de Chromium, y no se elige a ciegas.
    if any(name.startswith(query + " ") or query.startswith(name + " ") for name in app.names) or any(
        word.startswith(query + " ") for word in app.keywords
    ):
        return 3
    if query in app.keywords:
        return 2
    # Una palabra con peso en común («navegador» en «Navegador web»): sirve para listar candidatas.
    words = {word for word in query.split() if len(word) > 3}
    if any(words & set(label.split()) for label in (*app.names, *app.keywords)):
        return 1
    return 0


#: Desde qué puntaje una coincidencia alcanza para abrir: una palabra suelta en común sólo sirve para sugerir.
SURE = 2


def find_apps(apps: list[App], query: str, *, loose: bool = False) -> list[App]:
    """Las apps que mejor coinciden con lo pedido: una si está claro, varias si hay empate, ninguna si no está.

    Con `loose`, también las que sólo comparten una palabra (para sugerir, nunca para abrir).
    """
    wanted = normalize(query)
    if not wanted:
        return []
    floor = 1 if loose else SURE
    # Un alias manda: «code» es Visual Studio Code; si no está instalado, no se abre otra cosa que diga «code».
    for candidate in ALIASES.get(wanted) or (wanted,):
        scored = [(score, app) for app in apps if (score := _score(app, candidate)) >= floor]
        if scored:
            best = max(score for score, _app in scored)
            return [app for score, app in scored if score == best]
    return []


#: Dónde guarda cada navegador sus perfiles (su «Local State») y cómo se lo abre con uno.
BROWSERS: list[tuple[Path, list[str]]] = [
    (Path.home() / "snap/chromium/common/chromium/Local State", ["chromium"]),
    (Path.home() / ".config/chromium/Local State", ["chromium"]),
    (Path.home() / ".config/google-chrome/Local State", ["google-chrome"]),
]
_PROFILE_WORD = r"(?:sesion|perfil|cuenta|usuario)"
_BROWSER_NAME = r"(?:google\s+)?(?:chrome|chromium|el\s+navegador|navegador)"
#: «en chrome» suelto: con un perfil pedido el navegador ya está dicho.
_IN_BROWSER = re.compile(rf"\s+(?:en|de|desde)\s+{_BROWSER_NAME}\b")
#: «en la sesión Trabajo (de Chrome)», «con mi perfil Trabajo», «con la cuenta trabajo».
_PROFILE = re.compile(
    rf"\s+(?:en|con|de|desde)\s+(?:la\s+|el\s+|mi\s+)?{_PROFILE_WORD}\s+(?:del?\s+)?(?P<name>[a-z0-9 ]+?)"
    rf"(?:\s+(?:de|en|del)\s+{_BROWSER_NAME})?(?=\s+y\s|$)"
)


@dataclass(frozen=True)
class BrowserProfile:
    """Un perfil del navegador («Trabajo») y cómo se abre con él."""

    name: str
    directory: str
    command: list[str]


def read_profiles(browsers: list[tuple[Path, list[str]]]) -> dict[str, BrowserProfile]:
    """Los perfiles por su nombre normalizado. Sólo los nombres y carpetas del «Local State»: nada de la sesión."""
    found: dict[str, BrowserProfile] = {}
    for state, command in browsers:
        try:
            cache = json.loads(state.read_text(encoding="utf-8"))["profile"]["info_cache"]
        except FileNotFoundError:
            continue
        except (OSError, ValueError, KeyError, TypeError) as exc:
            logger.warning("hablationx: no pude leer los perfiles de %s: %s", state, exc)
            continue
        for directory, info in cache.items():
            name = str((info or {}).get("name") or "").strip()
            if name:
                found.setdefault(normalize(name), BrowserProfile(name=name, directory=directory, command=command))
    return found


class AppLauncher:
    """El catálogo de apps (se lee una vez por sesión) y cómo se abre una."""

    #: Lo que se espera a que `gio launch` confirme que la app arrancó.
    launch_timeout_s = 10.0

    def __init__(self, dirs: list[Path] | None = None, browsers: list[tuple[Path, list[str]]] | None = None) -> None:
        self._dirs = dirs
        self._apps: list[App] | None = None
        self._browsers = BROWSERS if browsers is None else browsers

    def browser_profile(self, name: str) -> BrowserProfile | None:
        return read_profiles(self._browsers).get(normalize(name))

    def profile_names(self) -> list[str]:
        return [profile.name for profile in read_profiles(self._browsers).values()]

    def split_profile(self, text: str) -> tuple[str, BrowserProfile | None]:
        """El pedido sin «en la sesión Trabajo de Chrome», y ese perfil; el pedido normalizado y None si no nombra
        uno que exista. Lucas (19/12): sin esto el pedido iba al modelo, que se perdía eligiendo el perfil."""
        plain = tidy_request(text)
        match = _PROFILE.search(plain)
        profile = self.browser_profile(match.group("name")) if match else None
        if match is not None and profile is None:
            return plain, None
        rest = plain[: match.start()] + plain[match.end() :] if match else plain
        # «en Chrome» sin perfil es el navegador de siempre (el que abre los enlaces).
        return re.sub(r"\s+", " ", _IN_BROWSER.sub("", rest)).strip(), profile

    def apps(self) -> list[App]:
        if self._apps is None:
            self._apps = load_apps(self._dirs)
        return self._apps

    async def warm(self) -> None:
        """Lee el catálogo en un hilo: son ~140 ms de archivos que no deben frenar el bucle de eventos."""
        if self._apps is None:
            await asyncio.to_thread(self.apps)

    def find(self, query: str, *, loose: bool = False) -> list[App]:
        return find_apps(self.apps(), query, loose=loose)

    def site(self, query: str) -> str | None:
        """La dirección si lo pedido es un sitio y no hay una app instalada que se llame exactamente así."""
        url = site_url(query)
        if url is None:
            return None
        wanted = normalize(query)
        if any(wanted in app.names for app in self.apps()):
            return None
        # Un alias de app instalada («google» → Chrome) le gana al sitio del mismo nombre.
        if wanted in ALIASES and self.find(wanted):
            return None
        return url

    async def open_url(self, url: str, profile: BrowserProfile | None = None) -> bool | None:
        """Abre la dirección en el navegador de la persona, como un enlace (o con el perfil pedido). True si la abrió,
        False si el navegador falló, None si todavía no contestó (sigue abriendo)."""
        command = (
            [*profile.command, f"--profile-directory={profile.directory}", url] if profile else ["gio", "open", url]
        )
        process = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            code = await asyncio.wait_for(process.wait(), timeout=self.launch_timeout_s)
        except TimeoutError:
            logger.warning("hablationx: el navegador no confirmó que abrió %s", url)
            return None
        if code != 0:
            logger.warning("hablationx: gio open falló (código %s) con %s", code, url)
            return False
        return True

    async def launch(self, app: App) -> bool:
        """La abre como el escritorio, por la ruta de su lanzador. True si arrancó; False si todavía no confirmó.

        Por la ruta y no por el id: el catálogo y el lanzador no buscan cada uno por su lado (y un id que
        empieza con «-» no se lee como opción). Los errores van a un archivo y no a un caño: la app hereda la
        salida, y esperar a que el caño se cerrara era esperar a que la persona cerrara la app.
        """
        with tempfile.TemporaryFile() as errors:
            process = await asyncio.create_subprocess_exec(
                "gio",
                "launch",
                str(app.path),
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=errors,
                start_new_session=True,
            )
            try:
                code = await asyncio.wait_for(process.wait(), timeout=self.launch_timeout_s)
            except TimeoutError:
                logger.warning("hablationx: %s no confirmó que arrancó en %.0f s", app.id, self.launch_timeout_s)
                return False
            if code:
                errors.seek(0)
                detail = errors.read(2000).decode(errors="replace").strip()
                raise RuntimeError(detail or f"gio launch salió con {code}")
        return True
