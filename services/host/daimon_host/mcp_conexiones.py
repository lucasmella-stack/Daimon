"""Conexiones a servidores MCP remotos con su propio inicio de sesión (OAuth), como un cliente MCP de verdad.

Daimon se presenta ante el servidor, se registra solo (registro dinámico o CIMD, sin que la persona
cree una app en ningún lado), abre el navegador para que la persona autorice y recibe la vuelta en
`/v1/mcp/oauth/callback`. Todo eso lo hace el SDK oficial (`mcp.client.auth.OAuthClientProvider`,
con PKCE); acá van el almacén cifrado, la vuelta del navegador y la lista de servicios.

Los tokens y el registro de cliente van cifrados con la bóveda del correo en sus propios archivos
(`mcp-servers.json`/`.key`). Nunca vuelven en una respuesta ni van a un log. Desconectar los borra de
esta compu; el permiso sigue en el servicio hasta que la persona lo quite ahí.

La lista de servicios sale de sondear cada uno sin cuenta (26/11/2026): contestan 401 con su metadata
de recurso y su servidor de autorización ofrece registro dinámico. El 28/11/2026 se sondearon 60 y
entraron 41 más, diez de ellos abiertos (documentación y repos públicos, sin cuenta). Slack,
HubSpot, Box y Render no ofrecen registro dinámico y Atlassian no publica su metadata de recurso: no
están. GitHub entró el 13/12/2026 con el flujo por código (`mcp_github`), y Google Calendar y YouTube
sin servidor MCP, con herramientas propias (`mcp_google`). Stripe entró el 29/11/2026 (sondeado igual): mueve plata, y por eso cada conexión nace en
«sólo lectura».

Cada conexión tiene su permiso, que elige la persona (29/11/2026): con «lectura» los bots sólo ven
las herramientas que el servidor declara de sólo lectura; con «escritura» también las demás, que
igual no corren solas (cada una se propone y la persona aprueba). Que una herramienta «sólo lee» lo
dice el propio servidor: en los que no piden cuenta y en los agregados por dirección, donde nadie
más responde por esa declaración, la primera lectura también se propone, y recién aprobada las
siguientes corren directo.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import ipaddress
import json
import logging
import secrets
import time
import webbrowser
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .auth_github import GithubServiceError
from .config import default_config_path
from .mcp_github import ClienteGithub, Codigo, FalloGithub, GithubDispositivo, esperar_token, leer_codigo
from .mcp_google import ALCANCES_ESCRITURA, FalloGoogle, GoogleServicios, IncertoGoogle
from .mcp_google import HERRAMIENTAS as HERRAMIENTAS_GOOGLE

logger = logging.getLogger(__name__)

#: Cuánto se espera a que la persona autorice en el navegador.
ESPERA_AUTORIZACION = 300.0
#: Cuánto se espera a que el servidor conteste (descubrir, registrar, listar herramientas).
ESPERA_SERVIDOR = 30.0
MAX_HERRAMIENTAS = 200


@dataclass(frozen=True, slots=True)
class Servicio:
    id: str
    label: str
    url: str
    what: str
    #: Cómo se inicia sesión: "oauth" (el del servidor, con el SDK), "codigo" (GitHub, ver `mcp_github`)
    #: o "google" (Calendar y YouTube: sin servidor MCP, ver `mcp_google`).
    acceso: str = "oauth"


CATALOGO: tuple[Servicio, ...] = (
    Servicio("notion", "Notion", "https://mcp.notion.com/mcp", "Páginas y bases de datos"),
    Servicio("linear", "Linear", "https://mcp.linear.app/mcp", "Issues y proyectos"),
    Servicio("cloudflare", "Cloudflare", "https://bindings.mcp.cloudflare.com/mcp", "Workers, KV, R2 y D1"),
    Servicio("vercel", "Vercel", "https://mcp.vercel.com", "Proyectos y deploys"),
    Servicio("supabase", "Supabase", "https://mcp.supabase.com/mcp", "Bases de datos y proyectos"),
    Servicio("sentry", "Sentry", "https://mcp.sentry.dev/mcp", "Errores y avisos"),
    Servicio("huggingface", "Hugging Face", "https://huggingface.co/mcp", "Modelos, datasets y Spaces"),
    Servicio("canva", "Canva", "https://mcp.canva.com/mcp", "Diseños"),
    # Sondeados el 28/11/2026: los que piden cuenta contestan 401 con su metadata y registro dinámico;
    # del `context7` para abajo no piden cuenta (documentación y repos públicos) y listan sus herramientas.
    Servicio("neon", "Neon", "https://mcp.neon.tech/mcp", "Postgres sin servidor"),
    Servicio("planetscale", "PlanetScale", "https://mcp.pscale.dev/mcp/planetscale", "Bases de datos MySQL y Postgres"),
    Servicio("prisma", "Prisma", "https://mcp.prisma.io/mcp", "Prisma Postgres y sus bases"),
    Servicio("instant", "InstantDB", "https://mcp.instantdb.com/mcp", "Bases en tiempo real"),
    Servicio("netlify", "Netlify", "https://netlify-mcp.netlify.app/mcp", "Sitios y deploys"),
    # 12/12/2026: con la app OAuth «Daimon» de GitHub y su código (el servidor no deja registrarse solo).
    Servicio("github", "GitHub", "https://api.githubcopilot.com/mcp", "Repos, issues y pull requests", "codigo"),
    # 12/12/2026: con el cliente de Google de Gmail y herramientas propias de sólo lectura (`mcp_google`).
    Servicio(
        "google-calendar",
        "Google Calendar",
        "https://www.googleapis.com/calendar/v3",
        "Tu agenda: calendarios y eventos",
        "google",
    ),
    Servicio(
        "youtube",
        "YouTube",
        "https://www.googleapis.com/youtube/v3",
        "Videos, tus suscripciones y tus listas",
        "google",
    ),
    Servicio("gitlab", "GitLab", "https://gitlab.com/api/v4/mcp", "Repos, merge requests e issues"),
    Servicio("buildkite", "Buildkite", "https://mcp.buildkite.com/mcp", "Pipelines y builds"),
    Servicio("semgrep", "Semgrep", "https://mcp.semgrep.ai/mcp", "Análisis de seguridad del código"),
    Servicio("honeycomb", "Honeycomb", "https://mcp.honeycomb.io/mcp", "Trazas y observabilidad"),
    Servicio(
        "globalping", "Globalping", "https://mcp.globalping.dev/mcp", "Ping, traceroute y DNS desde todo el mundo"
    ),
    Servicio("jam", "Jam", "https://mcp.jam.dev/mcp", "Reportes de bugs con su grabación"),
    Servicio("stytch", "Stytch", "https://mcp.stytch.dev/mcp", "Inicio de sesión de tus apps"),
    Servicio("apify", "Apify", "https://mcp.apify.com", "Scrapers y automatización web"),
    Servicio("intercom", "Intercom", "https://mcp.intercom.com/mcp", "Conversaciones con clientes"),
    Servicio("monday", "monday.com", "https://mcp.monday.com/mcp", "Tableros y tareas"),
    Servicio("clickup", "ClickUp", "https://mcp.clickup.com/mcp", "Tareas y documentos"),
    Servicio("airtable", "Airtable", "https://mcp.airtable.com/mcp", "Bases y tablas"),
    Servicio("shortcut", "Shortcut", "https://mcp.shortcut.com/mcp", "Historias y épicas"),
    Servicio("todoist", "Todoist", "https://ai.todoist.net/mcp", "Tareas"),
    Servicio("zapier", "Zapier", "https://mcp.zapier.com/api/mcp/mcp", "Acciones en las apps que tengas en Zapier"),
    Servicio("dropbox", "Dropbox", "https://mcp.dropbox.com/mcp", "Archivos"),
    Servicio("calendly", "Calendly", "https://mcp.calendly.com", "Agenda y reuniones"),
    Servicio("granola", "Granola", "https://mcp.granola.ai/mcp", "Notas de reuniones"),
    Servicio("fireflies", "Fireflies", "https://api.fireflies.ai/mcp", "Transcripciones de reuniones"),
    Servicio("figma", "Figma", "https://mcp.figma.com/mcp", "Diseños y componentes"),
    Servicio("miro", "Miro", "https://mcp.miro.com/", "Pizarras"),
    Servicio("gamma", "Gamma", "https://mcp.gamma.app/mcp", "Presentaciones"),
    Servicio("mermaid", "Mermaid Chart", "https://mcp.mermaidchart.com/mcp", "Diagramas"),
    Servicio("webflow", "Webflow", "https://mcp.webflow.com/mcp", "Sitios y CMS"),
    Servicio("wix", "Wix", "https://mcp.wix.com/mcp", "Sitios"),
    Servicio("sanity", "Sanity", "https://mcp.sanity.io", "Contenido estructurado"),
    Servicio("context7", "Context7", "https://mcp.context7.com/mcp", "Documentación al día de miles de librerías"),
    Servicio(
        "deepwiki", "DeepWiki", "https://mcp.deepwiki.com/mcp", "Preguntas sobre cualquier repo público de GitHub"
    ),
    Servicio("gitmcp", "GitMCP", "https://gitmcp.io/docs", "Documentación y código de repos públicos"),
    Servicio("mslearn", "Microsoft Learn", "https://learn.microsoft.com/api/mcp", "Documentación de Microsoft y Azure"),
    Servicio(
        "aws-docs", "AWS Docs", "https://knowledge-mcp.global.api.aws", "Documentación de AWS y qué hay en cada región"
    ),
    Servicio(
        "cloudflare-docs", "Cloudflare Docs", "https://docs.mcp.cloudflare.com/mcp", "Documentación de Cloudflare"
    ),
    Servicio("openai-docs", "OpenAI Docs", "https://developers.openai.com/mcp", "Documentación de la API de OpenAI"),
    Servicio("astro-docs", "Astro Docs", "https://mcp.docs.astro.build/mcp", "Documentación de Astro"),
    Servicio("svelte", "Svelte", "https://mcp.svelte.dev/mcp", "Documentación de Svelte y SvelteKit"),
    Servicio("exa", "Exa", "https://mcp.exa.ai/mcp", "Búsqueda en la web"),
    # Sondeado el 29/11/2026. Mueve plata: como toda conexión, nace en sólo lectura.
    Servicio("stripe", "Stripe", "https://mcp.stripe.com", "Pagos, clientes y facturas"),
)
_POR_ID = {s.id: s for s in CATALOGO}


#: Otra cuenta de un servicio de Google: `youtube--a1b2c3`. Cada una es una conexión con su acceso,
#: su permiso y su lista; el id cabe en el de los bots (`bots.store._ID_SERVIDOR_MCP`).
CUENTA = "--"
MAX_CUENTAS = 10


def base_de(server_id: str) -> str:
    """El servicio del catálogo de una conexión: el mismo id, o el de antes de `--` en otra cuenta."""
    return server_id.split(CUENTA, 1)[0]


#: Lo que una conexión deja hacer a los bots. Lo elige la persona; nace en el más chico.
LECTURA, ESCRITURA = "lectura", "escritura"
PERMISOS = (LECTURA, ESCRITURA)


class ConexionInvalida(ValueError):
    """Lo que llegó no sirve. El texto va a la pantalla tal cual."""


class ResultadoIncierto(ConexionInvalida):
    """El pedido a la herramienta ya salió y se cortó antes de la respuesta: pudo haberse hecho."""


#: El acuerdo con el servidor para saber si una herramienta sólo lee (`True`/`False`), en las dos formas.
def es_solo_lectura(anotaciones: dict[str, Any] | None) -> bool:
    """Sólo lee si el servidor lo declara y no la marca destructiva. Sin declaración, escribe."""
    a = anotaciones or {}
    lee = a.get("read_only_hint") is True or a.get("readOnlyHint") is True
    destruye = a.get("destructive_hint") is True or a.get("destructiveHint") is True
    return lee and not destruye


def _loopback(host: str) -> bool:
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def validar_url(valor: Any) -> str:
    """https (o http sólo a esta misma compu), sin usuario ni clave, sin consulta ni fragmento."""
    if not isinstance(valor, str) or not valor.strip() or len(valor) > 2048:
        raise ConexionInvalida("Falta la dirección del servidor MCP.")
    url = valor.strip()
    try:
        partes = urlsplit(url)
        host = partes.hostname or ""
        partes.port  # noqa: B018 - valida el puerto
    except ValueError:
        raise ConexionInvalida("Esa dirección no se entiende.") from None
    if not host or partes.username is not None or partes.password is not None or partes.query or partes.fragment:
        raise ConexionInvalida("La dirección va sin usuario, sin clave y sin nada después de «?» o «#».")
    if partes.scheme != "https" and not (partes.scheme == "http" and _loopback(host)):
        raise ConexionInvalida("El servidor MCP tiene que usar https.")
    return url.rstrip("/") if partes.path not in ("", "/") else url


def autorizacion_permitida(direccion: str, servidor: str) -> bool:
    """Si la dirección para iniciar sesión, que la arma el servidor MCP, se puede abrir en el navegador.

    Tiene que ser https. La única excepción es http hacia esta misma compu, y sólo cuando el servidor
    MCP también corre en esta compu: uno remoto no puede hacer que el navegador abra un puerto local.
    """
    try:
        partes, origen = urlsplit(direccion), urlsplit(servidor)
        destino, del_servidor = partes.hostname or "", origen.hostname or ""
    except ValueError:
        return False
    if partes.scheme == "https":
        return bool(destino)
    return partes.scheme == "http" and _loopback(destino) and _loopback(del_servidor)


def id_propio(url: str) -> str:
    """El id de un servidor agregado por dirección: estable para la misma dirección."""
    return "srv-" + hashlib.sha256(url.encode()).hexdigest()[:12]


class BovedaMcp:
    """Los servidores conectados: dirección, nombre, tokens, registro de cliente y herramientas, cifrados.

    Es la bóveda del correo con otros archivos. Una entrada sin tokens es un servidor agregado que
    todavía no terminó de conectar.
    """

    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("mcp-servers.json"), base.with_name("mcp-servers.key"))

    def locked(self) -> bool:
        return self._vault.locked()

    def ids(self) -> list[str]:
        return [cuenta.email for cuenta in self._vault.accounts()]

    def leer(self, server_id: str) -> dict[str, Any] | None:
        try:
            return json.loads(self._vault.refresh_token(server_id))
        except KeyError:
            return None

    def escribir(self, server_id: str, datos: dict[str, Any]) -> None:
        self._vault.put_account(server_id, json.dumps(datos))

    def actualizar(self, server_id: str, **cambios: Any) -> dict[str, Any]:
        datos = self.leer(server_id) or {}
        datos.update(cambios)
        self.escribir(server_id, datos)
        return datos

    def borrar(self, server_id: str) -> None:
        self._vault.delete_account(server_id)

    def reset(self) -> None:
        self._vault.reset()


class _Almacen:
    """El `TokenStorage` del SDK sobre la bóveda, para un servidor."""

    def __init__(self, boveda: BovedaMcp, server_id: str) -> None:
        self._boveda = boveda
        self._id = server_id

    async def get_tokens(self) -> Any:
        from mcp.shared.auth import OAuthToken

        datos = (self._boveda.leer(self._id) or {}).get("tokens")
        return OAuthToken.model_validate(datos) if datos else None

    async def set_tokens(self, tokens: Any) -> None:
        # El vencimiento absoluto: el token guardado sólo trae `expires_in`, relativo a cuando se emitió.
        vence = time.time() + tokens.expires_in if tokens.expires_in else None
        self._boveda.actualizar(self._id, tokens=tokens.model_dump(mode="json", exclude_none=True), vence=vence)

    def metadata(self) -> dict[str, Any]:
        """Lo descubierto del servidor de autorización la última vez (dónde se pide el token)."""
        datos = (self._boveda.leer(self._id) or {}).get("oauth")
        return datos if isinstance(datos, dict) else {}

    def guardar_metadata(self, contexto: Any) -> None:
        if contexto.oauth_metadata is None:
            return
        self._boveda.actualizar(
            self._id,
            oauth={
                "metadata": contexto.oauth_metadata.model_dump(mode="json", exclude_none=True),
                "auth_server_url": contexto.auth_server_url,
            },
        )

    def vencimiento(self) -> float | None:
        vence = (self._boveda.leer(self._id) or {}).get("vence")
        return float(vence) if isinstance(vence, (int, float)) else None

    async def get_client_info(self) -> Any:
        from mcp.shared.auth import OAuthClientInformationFull

        datos = (self._boveda.leer(self._id) or {}).get("client_info")
        return OAuthClientInformationFull.model_validate(datos) if datos else None

    async def set_client_info(self, client_info: Any) -> None:
        self._boveda.actualizar(self._id, client_info=client_info.model_dump(mode="json", exclude_none=True))


@dataclass
class _Espera:
    """Un inicio de sesión en curso: la dirección para autorizar y la vuelta del navegador."""

    tarea: asyncio.Task[Any]
    url_autorizar: asyncio.Future[str]
    vuelta: asyncio.Future[Any]
    estado: str | None = None
    #: El código que la persona escribe en el servicio (GitHub); None en el OAuth con redirección.
    codigo: str | None = None


class ConexionesMcp:
    """Conectar, listar y desconectar servidores MCP remotos."""

    def __init__(
        self,
        boveda: BovedaMcp,
        *,
        redirect_uri: str,
        abrir_navegador: Callable[[str], bool] = webbrowser.open,
        sesion: Callable[..., Any] | None = None,
        github: ClienteGithub | None = None,
        google: GoogleServicios | None = None,
        dormir: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._boveda = boveda
        self._redirect_uri = redirect_uri
        self._abrir = abrir_navegador
        self._sesion = sesion or _sesion_mcp
        self._github = github or GithubDispositivo()
        self._google = google
        self._dormir = dormir
        self._esperas: dict[str, _Espera] = {}
        #: Cuentas de Google sin nombre a las que ya se le preguntó en este proceso (una vez basta).
        self._nombre_buscado: set[str] = set()
        self._al_desconectar: list[Callable[[str], Any]] = []
        # httpx2 en INFO escribe cada URL; las del OAuth llevan `state` y códigos.
        logging.getLogger("httpx2").setLevel(logging.WARNING)

    # --- qué hay -----------------------------------------------------------------------------------

    def servicio(self, server_id: str) -> tuple[str, str]:
        """(nombre, dirección) de un servidor del catálogo o agregado. `ConexionInvalida` si no existe."""
        if server_id in _POR_ID:
            s = _POR_ID[server_id]
            return s.label, s.url
        if CUENTA in server_id:
            datos = self._boveda.leer(server_id) or {}
            base = base_de(server_id)
            if base not in _POR_ID or datos.get("base") != base:
                raise ConexionInvalida("Esa cuenta no está en la lista.")
            return _etiqueta_cuenta(_POR_ID[base].label, datos), _POR_ID[base].url
        datos = self._boveda.leer(server_id) if server_id.startswith("srv-") else None
        if not datos or not datos.get("url"):
            raise ConexionInvalida("Ese servidor MCP no está en la lista.")
        return str(datos.get("label") or datos["url"]), str(datos["url"])

    def _acceso(self, server_id: str) -> str | None:
        """Cómo se inicia sesión en una conexión del catálogo (o en otra cuenta de uno); None si es agregada."""
        s = _POR_ID.get(base_de(server_id))
        return s.acceso if s is not None and (server_id in _POR_ID or CUENTA in server_id) else None

    def _quiere_escribir(self, server_id: str) -> bool:
        return base_de(server_id) in ALCANCES_ESCRITURA and self.permiso(server_id) == ESCRITURA

    def agregar_cuenta(self, base: str) -> str:
        """Otra cuenta de un servicio de Google: una conexión nueva, sin conectar. Devuelve su id."""
        if base not in _POR_ID or _POR_ID[base].acceso != "google":
            raise ConexionInvalida("Ese servicio no admite otra cuenta.")
        otras = [i for i in self._boveda.ids() if i.startswith(base + CUENTA)]
        if len(otras) >= MAX_CUENTAS:
            raise ConexionInvalida(f"Ya hay {MAX_CUENTAS} cuentas más de este servicio: quitá alguna primero.")
        server_id = f"{base}{CUENTA}{secrets.token_hex(3)}"
        self._boveda.escribir(server_id, {"base": base})
        return server_id

    def estado(self) -> dict[str, Any]:
        from .mail.vault import VaultLocked

        locked = self._boveda.locked()
        guardados: dict[str, dict[str, Any]] = {}
        if not locked:
            try:
                guardados = {i: self._boveda.leer(i) or {} for i in self._boveda.ids()}
            except VaultLocked:
                locked = True

        def fila(server_id: str, label: str, url: str, what: str, propio: bool) -> dict[str, Any]:
            datos = guardados.get(server_id, {})
            herramientas = datos.get("tools") or []
            espera = self._esperas.get(server_id)
            esperando = espera is not None and not espera.tarea.done()
            return {
                "id": server_id,
                "label": label,
                "url": url,
                "what": what,
                "custom": propio,
                "connected": bool(datos.get("tokens")) or bool(datos.get("open")),
                "waiting": esperando,
                "user_code": espera.codigo if esperando and espera else None,
                "tools": [
                    {
                        "name": h.get("name"),
                        "description": h.get("description", ""),
                        # Lo que dice el servidor y lo que eligió la persona: las dos llaves (`confiar`).
                        "reads": es_solo_lectura(h.get("annotations")),
                        "trusted": h.get("name") in _confiadas_de(datos),
                    }
                    for h in herramientas
                ],
                "error": datos.get("error"),
                "permission": _permiso_de(datos),
                # Google: el nombre de la cuenta (canal o correo) y si se le puede sumar otra.
                "account": datos.get("account"),
                "accounts": base_de(server_id) in _POR_ID and _POR_ID[base_de(server_id)].acceso == "google",
                # Google: «Leer y escribir» con un acceso que sólo lee. Se arregla con Actualizar.
                "needs_reconnect": _falta_escritura(server_id, datos),
            }

        filas = [fila(s.id, s.label, s.url, s.what, False) for s in CATALOGO]
        for i, d in guardados.items():
            base = base_de(i)
            if CUENTA in i and base in _POR_ID and d.get("base") == base:
                s = _POR_ID[base]
                filas.append({**fila(i, _etiqueta_cuenta(s.label, d), s.url, s.what, False), "account_of": base})
        filas += [
            fila(i, str(d.get("label") or d.get("url")), str(d.get("url")), "Agregado por dirección", True)
            for i, d in guardados.items()
            if i.startswith("srv-") and d.get("url")
        ]
        return {"locked": locked, "servers": filas}

    def agregar(self, url: Any, label: Any = None) -> str:
        direccion = validar_url(url)
        if any(s.url == direccion for s in CATALOGO):
            raise ConexionInvalida("Ese servidor ya está en la lista: conectalo desde ahí.")
        nombre = label.strip()[:60] if isinstance(label, str) and label.strip() else urlsplit(direccion).hostname
        server_id = id_propio(direccion)
        if self._boveda.leer(server_id) is None:
            self._boveda.escribir(server_id, {"url": direccion, "label": nombre})
        return server_id

    # --- conectar ----------------------------------------------------------------------------------

    async def conectar(self, server_id: str) -> dict[str, Any]:
        """Empieza (o retoma) la conexión. Devuelve "connected" con sus herramientas, o "waiting" con la
        dirección para autorizar si el servidor pide inicio de sesión."""
        _label, url = self.servicio(server_id)
        await self._soltar_previa(server_id)
        if self._acceso(server_id) == "codigo":
            return await self._conectar_con_codigo(server_id, url)
        if self._acceso(server_id) == "google":
            return await self._conectar_google(server_id)
        loop = asyncio.get_running_loop()
        espera = _Espera(tarea=None, url_autorizar=loop.create_future(), vuelta=loop.create_future())  # type: ignore[arg-type]

        async def redirigir(direccion: str) -> None:
            # La dirección la arma el servidor: sólo se abre (y se muestra) si es de fiar.
            if not autorizacion_permitida(direccion, url):
                raise ConexionInvalida("Ese servicio pide iniciar sesión en una dirección que no es https.")
            espera.estado = (parse_qs(urlsplit(direccion).query).get("state") or [None])[0]
            if not espera.url_autorizar.done():
                espera.url_autorizar.set_result(direccion)

        async def esperar_vuelta() -> Any:
            return await asyncio.wait_for(asyncio.shield(espera.vuelta), ESPERA_AUTORIZACION)

        espera.tarea = asyncio.create_task(self._conectar(server_id, url, redirigir, esperar_vuelta))
        self._esperas[server_id] = espera
        hecho, _ = await asyncio.wait(
            {espera.tarea, espera.url_autorizar}, timeout=ESPERA_SERVIDOR, return_when=asyncio.FIRST_COMPLETED
        )
        if espera.url_autorizar in hecho or espera.url_autorizar.done():
            direccion = espera.url_autorizar.result()
            abierto = await asyncio.to_thread(self._abrir_sin_caer, direccion)
            return {"status": "waiting", "auth_url": direccion, "opened": abierto}
        if espera.tarea in hecho:
            return await espera.tarea
        espera.tarea.cancel()
        raise ConexionInvalida("El servidor MCP no contestó a tiempo. Probá de nuevo en un rato.")

    async def _soltar_previa(self, server_id: str) -> None:
        previa = self._esperas.get(server_id)
        if previa is not None and not previa.tarea.done():
            previa.tarea.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await previa.tarea

    async def _conectar_con_codigo(self, server_id: str, url: str) -> dict[str, Any]:
        """GitHub: pide el código, abre github.com/login/device y espera la autorización en segundo plano."""
        try:
            codigo = leer_codigo(await asyncio.to_thread(self._github.pedir_codigo))
        except GithubServiceError:
            raise ConexionInvalida("No se pudo hablar con GitHub. Probá de nuevo en un rato.") from None
        except FalloGithub as exc:
            raise ConexionInvalida(str(exc)) from None
        loop = asyncio.get_running_loop()
        espera = _Espera(
            tarea=None,  # type: ignore[arg-type]
            url_autorizar=loop.create_future(),
            vuelta=loop.create_future(),
            codigo=codigo.usuario,
        )
        espera.url_autorizar.set_result(codigo.direccion)
        espera.tarea = asyncio.create_task(self._esperar_codigo(server_id, url, codigo))
        self._esperas[server_id] = espera
        abierto = await asyncio.to_thread(self._abrir_sin_caer, codigo.direccion)
        return {"status": "waiting", "auth_url": codigo.direccion, "user_code": codigo.usuario, "opened": abierto}

    async def _esperar_codigo(self, server_id: str, url: str, codigo: Codigo) -> dict[str, Any]:
        from mcp.shared.auth import OAuthToken

        try:
            token, alcances = await esperar_token(self._github, codigo, self._dormir)
        except FalloGithub as exc:
            self._boveda.actualizar(server_id, error=str(exc))
            raise ConexionInvalida(str(exc)) from None
        await _Almacen(self._boveda, server_id).set_tokens(
            OAuthToken(access_token=token, token_type="Bearer", scope=alcances)
        )

        async def rechazado(*_args: Any) -> Any:
            raise ConexionInvalida("GitHub no aceptó el acceso. Tocá Conectar otra vez.")

        try:
            return await self._conectar(server_id, url, rechazado, rechazado)
        except ConexionInvalida:
            # Un token que el servidor no acepta no queda guardado: si no, se vería «conectado».
            self._boveda.actualizar(server_id, tokens=None)
            raise

    def _servicios_google(self) -> GoogleServicios:
        if self._google is None:
            raise ConexionInvalida(
                "Primero cargá el cliente de Google en Conexiones → Correo (el mismo que usa Gmail)."
            )
        return self._google

    async def _conectar_google(self, server_id: str) -> dict[str, Any]:
        """Calendar o YouTube: el inicio de sesión de Google con su permiso, y la vuelta por la de siempre."""
        try:
            direccion, estado, verificador = self._servicios_google().empezar(
                base_de(server_id), self._redirect_uri, escribir=self._quiere_escribir(server_id)
            )
        except FalloGoogle as exc:
            raise ConexionInvalida(str(exc)) from None
        loop = asyncio.get_running_loop()
        espera = _Espera(
            tarea=None,  # type: ignore[arg-type]
            url_autorizar=loop.create_future(),
            vuelta=loop.create_future(),
            estado=estado,
        )
        espera.url_autorizar.set_result(direccion)
        espera.tarea = asyncio.create_task(self._esperar_google(server_id, verificador, espera))
        self._esperas[server_id] = espera
        abierto = await asyncio.to_thread(self._abrir_sin_caer, direccion)
        return {"status": "waiting", "auth_url": direccion, "opened": abierto}

    async def _esperar_google(self, server_id: str, verificador: str, espera: _Espera) -> dict[str, Any]:
        try:
            resultado = await asyncio.wait_for(asyncio.shield(espera.vuelta), ESPERA_AUTORIZACION)
            tokens, vence = await self._servicios_google().terminar(
                base_de(server_id),
                resultado.code,
                verificador,
                self._redirect_uri,
                escribir=self._quiere_escribir(server_id),
            )
        except (ConexionInvalida, FalloGoogle) as exc:
            self._boveda.actualizar(server_id, error=str(exc))
            raise ConexionInvalida(str(exc)) from None
        except TimeoutError:
            mensaje = "Se cortó la espera. Tocá Conectar otra vez."
            self._boveda.actualizar(server_id, error=mensaje)
            raise ConexionInvalida(mensaje) from None
        # El nombre de la cuenta sólo distingue una de otra en la lista: si Google no lo da, se conecta igual.
        cuenta = await self._servicios_google().cuenta(base_de(server_id), str(tokens["access_token"]))
        datos = self._boveda.actualizar(
            server_id,
            tokens=tokens,
            vence=vence,
            tools=HERRAMIENTAS_GOOGLE[base_de(server_id)],
            error=None,
            open=False,
            account=cuenta,
        )
        return {"status": "connected", "tools": datos["tools"]}

    async def _llamar_google(self, server_id: str, herramienta: str, argumentos: dict[str, Any]) -> str:
        datos = self._boveda.leer(server_id) or {}
        tokens = datos.get("tokens")
        if not isinstance(tokens, dict):
            raise ConexionInvalida("Hay que conectar de nuevo este servicio en Conexiones.")
        servicios = self._servicios_google()
        try:
            acceso, renovado = await servicios.acceso(tokens, datos.get("vence"))
            if renovado is not None:
                self._boveda.actualizar(server_id, tokens=renovado[0], vence=renovado[1])
            if not datos.get("account") and server_id not in self._nombre_buscado:
                # Conectada sin nombre (antes de tener canal, o antes de que se guardara): se completa
                # ahora, una sola vez por proceso. Si Google no lo da, la llamada sigue igual.
                self._nombre_buscado.add(server_id)
                if nombre := await servicios.cuenta(base_de(server_id), acceso):
                    self._boveda.actualizar(server_id, account=nombre)
            texto = await servicios.llamar(base_de(server_id), herramienta, argumentos, acceso)
        except IncertoGoogle as exc:
            raise ResultadoIncierto(str(exc)) from None
        except FalloGoogle as exc:
            raise ConexionInvalida(str(exc)) from None
        return texto if len(texto) <= TOPE_RESULTADO else texto[:TOPE_RESULTADO] + "\n[…cortado]"

    async def _conectar(
        self,
        server_id: str,
        url: str,
        redirigir: Callable[[str], Awaitable[None]],
        esperar_vuelta: Callable[[], Awaitable[Any]],
    ) -> dict[str, Any]:
        try:
            herramientas, abierto = await self._sesion(
                url,
                almacen=_Almacen(self._boveda, server_id),
                redirect_uri=self._redirect_uri,
                redirigir=redirigir,
                esperar_vuelta=esperar_vuelta,
            )
        except ConexionInvalida as exc:
            self._boveda.actualizar(server_id, error=str(exc))
            raise
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # noqa: BLE001 - el texto del servidor no va a la pantalla: puede traer datos
            logger.warning("MCP %s: no se pudo conectar (%s)", server_id, type(_hoja(exc)).__name__)
            mensaje = _texto_de(exc)
            self._boveda.actualizar(server_id, error=mensaje)
            raise ConexionInvalida(mensaje) from None
        datos = self._boveda.actualizar(server_id, tools=herramientas, error=None, open=abierto)
        return {"status": "connected", "tools": datos["tools"]}

    def vuelta(self, code: str | None, state: str | None, error: str | None) -> str:
        """La vuelta del navegador. Devuelve el texto para la página que ve la persona."""
        from mcp.shared.auth import AuthorizationCodeResult

        espera = next((e for e in self._esperas.values() if state and e.estado == state and not e.vuelta.done()), None)
        if espera is None:
            return "Esta autorización ya no está en curso. Empezá la conexión de nuevo desde Daimon."
        if error or not code:
            espera.vuelta.set_exception(
                ConexionInvalida("No se dio permiso en el servicio. Podés intentarlo de nuevo.")
            )
            return "No se dio permiso. Podés cerrar esta ventana y volver a intentarlo desde Daimon."
        espera.vuelta.set_result(AuthorizationCodeResult(code=code, state=state))
        return "Listo, ya podés volver a Daimon."

    async def esperar(self, server_id: str) -> dict[str, Any]:
        """Espera a que termine una conexión en curso (para las pruebas y para quien quiera saberlo)."""
        espera = self._esperas.get(server_id)
        if espera is None:
            raise ConexionInvalida("No hay una conexión en curso.")
        return await espera.tarea

    def conectados(self) -> set[str]:
        """Los ids de los servidores conectados (con token, o abiertos)."""
        return {fila["id"] for fila in self.estado()["servers"] if fila["connected"]}

    def permiso(self, server_id: str) -> str:
        """`lectura` o `escritura`: lo que la persona eligió para esta conexión. Sin elegir, lectura."""
        return _permiso_de(self._boveda.leer(server_id) or {})

    def cambiar_permiso(self, server_id: str, permiso: Any) -> str:
        """Guarda el permiso de una conexión. `ConexionInvalida` si no es uno o si no está conectada."""
        if permiso not in PERMISOS:
            raise ConexionInvalida("El permiso es «lectura» o «escritura».")
        self.servicio(server_id)
        if server_id not in self.conectados():
            raise ConexionInvalida("Primero hay que conectar el servicio.")
        self._boveda.actualizar(server_id, permission=permiso)
        return permiso

    def confiadas(self, server_id: str) -> frozenset[str]:
        """Las herramientas que la persona dejó correr sin preguntar (su lista, en Conexiones)."""
        return _confiadas_de(self._boveda.leer(server_id) or {})

    def confiar(self, server_id: str, herramienta: Any, confiada: Any) -> list[str]:
        """Prende o apaga una herramienta en la lista de la persona. Devuelve la lista, ordenada.

        Corre sola sólo con las dos llaves: el servidor la declara de lectura y la persona la prendió.
        Una que cambia cosas no entra (siempre se propone). Vale mientras dure la conexión: desconectar
        borra lo guardado y al reconectar la lista empieza vacía.
        """
        if not isinstance(confiada, bool):
            raise ConexionInvalida("Falta decir si corre sola o no.")
        self.servicio(server_id)
        if server_id not in self.conectados():
            raise ConexionInvalida("Primero hay que conectar el servicio.")
        datos = self._boveda.leer(server_id) or {}
        declarada = next((h for h in datos.get("tools") or [] if h.get("name") == herramienta), None)
        if declarada is None:
            raise ConexionInvalida("Ese servicio no tiene esa herramienta.")
        lista = set(_confiadas_de(datos))
        if confiada:
            if not es_solo_lectura(declarada.get("annotations")):
                raise ConexionInvalida(f"«{herramienta}» cambia cosas: siempre se te propone antes de correr.")
            lista.add(str(herramienta))
        else:
            lista.discard(str(herramienta))
        self._boveda.actualizar(server_id, trusted_tools=sorted(lista))
        return sorted(lista)

    def herramientas(self, server_id: str) -> list[dict[str, Any]]:
        """Las herramientas guardadas la última vez que se conectó: sin red."""
        return list((self._boveda.leer(server_id) or {}).get("tools") or [])

    async def llamar(
        self, server_id: str, herramienta: str, argumentos: dict[str, Any], *, solo_si_lee: bool = False
    ) -> str:
        """Llama una herramienta con el acceso guardado. Nunca abre un inicio de sesión: si el servicio
        lo pide, es `ConexionInvalida` («hay que reconectar»). Devuelve el texto del resultado.

        Con `solo_si_lee`, antes de llamar se vuelve a pedir la lista al servidor: si la herramienta ya
        no se declara de sólo lectura, no se llama (lo guardado al conectar pudo cambiar).
        Si el pedido ya salió y se corta, es `ResultadoIncierto`: pudo haberse hecho.
        """
        _label, url = self.servicio(server_id)
        if self._acceso(server_id) == "google":
            return await self._llamar_google(server_id, herramienta, argumentos)

        async def sin_login(_direccion: str) -> None:
            raise ConexionInvalida("Hay que conectar de nuevo este servicio en Conexiones.")

        async def nunca() -> Any:
            raise ConexionInvalida("Hay que conectar de nuevo este servicio en Conexiones.")

        # Se marca justo antes de mandar la llamada: un corte después ya no es «no se hizo».
        salio: list[bool] = []
        try:
            return await asyncio.wait_for(
                _llamar_mcp(
                    url,
                    almacen=_Almacen(self._boveda, server_id),
                    redirect_uri=self._redirect_uri,
                    redirigir=sin_login,
                    esperar_vuelta=nunca,
                    herramienta=herramienta,
                    argumentos=argumentos,
                    solo_si_lee=solo_si_lee,
                    salio=salio,
                ),
                ESPERA_SERVIDOR * 2,
            )
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # noqa: BLE001 - el texto del servidor no va al modelo
            hoja = _hoja(exc)
            if isinstance(hoja, ConexionInvalida):
                raise hoja from None
            logger.warning("MCP %s: falló %s (%s)", server_id, herramienta, type(hoja).__name__)
            if salio and isinstance(hoja, Exception):
                raise ResultadoIncierto("Se cortó después de mandar el pedido: no se sabe si se hizo.") from None
            raise ConexionInvalida(_texto_de(hoja)) from None

    def al_desconectar(self, avisar: Callable[[str], Any]) -> None:
        """Quién se entera cuando se desconecta un servidor (las propuestas pendientes se retiran)."""
        self._al_desconectar.append(avisar)

    def desconectar(self, server_id: str) -> None:
        self.servicio(server_id)
        for avisar in self._al_desconectar:
            try:
                avisar(server_id)
            except Exception as exc:  # noqa: BLE001 - desconectar no puede fallar por lo que cuelga de él
                logger.warning("MCP: no se pudo retirar lo pendiente de %s (%s)", server_id, type(exc).__name__)
        espera = self._esperas.pop(server_id, None)
        if espera is not None and not espera.tarea.done():
            espera.tarea.cancel()
        if server_id.startswith("srv-") or self._boveda.leer(server_id) is not None:
            self._boveda.borrar(server_id)

    def _abrir_sin_caer(self, direccion: str) -> bool:
        try:
            return bool(self._abrir(direccion))
        except Exception as exc:  # noqa: BLE001 - si no se abre, la persona copia la dirección
            logger.warning("MCP: no se pudo abrir el navegador (%s)", type(exc).__name__)
            return False


def _falta_escritura(server_id: str, datos: dict[str, Any]) -> bool:
    escritura = ALCANCES_ESCRITURA.get(base_de(server_id))
    tokens = datos.get("tokens")
    if escritura is None or not isinstance(tokens, dict) or _permiso_de(datos) != ESCRITURA:
        return False
    return escritura not in str(tokens.get("scope", "")).split()


def _etiqueta_cuenta(servicio: str, datos: dict[str, Any]) -> str:
    cuenta = datos.get("account")
    return f"{servicio} · {cuenta}" if isinstance(cuenta, str) and cuenta else f"{servicio} · otra cuenta"


def _permiso_de(datos: dict[str, Any]) -> str:
    guardado = datos.get("permission")
    return guardado if guardado in PERMISOS else LECTURA


def _confiadas_de(datos: dict[str, Any]) -> frozenset[str]:
    guardadas = datos.get("trusted_tools")
    return frozenset(n for n in guardadas if isinstance(n, str)) if isinstance(guardadas, list) else frozenset()


def _hoja(exc: BaseException) -> BaseException:
    """La falla de verdad: el SDK corre en grupos de tareas y envuelve las fallas en ExceptionGroup."""
    while isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        exc = exc.exceptions[0]
    return exc


def _texto_de(exc: BaseException) -> str:
    """Un texto fijo según el tipo de falla: nunca lo que dijo el servidor."""
    from mcp.client.auth import OAuthFlowError, OAuthRegistrationError, OAuthTokenError

    exc = _hoja(exc)

    if isinstance(exc, asyncio.TimeoutError):
        return "Se cortó la espera de la autorización. Empezá la conexión de nuevo."
    if isinstance(exc, OAuthRegistrationError):
        return "El servicio no dejó que Daimon se registre solo: necesita una app propia."
    if isinstance(exc, OAuthTokenError):
        return "El servicio no aceptó la autorización. Probá de nuevo."
    if isinstance(exc, OAuthFlowError):
        return "No se pudo completar el inicio de sesión con el servicio."
    if isinstance(exc, ConexionInvalida):
        return str(exc)
    return "No se pudo hablar con el servidor MCP. Revisá la dirección y probá de nuevo."


TOPE_RESULTADO = 6_000


def _proveedor(
    url: str,
    almacen: _Almacen,
    redirect_uri: str,
    redirigir: Callable[[str], Awaitable[None]],
    esperar_vuelta: Callable[[], Awaitable[Any]],
) -> Any:
    """El `OAuthClientProvider` del SDK sobre la bóveda, con el vencimiento y la metadata guardados."""
    from mcp.client.auth import OAuthClientProvider
    from mcp.shared.auth import OAuthClientMetadata, OAuthMetadata

    class _Proveedor(OAuthClientProvider):
        """Al cargar el token guardado, le dice al SDK cuándo vence. Sin esto, después de reiniciar el
        host el SDK lo da por bueno, recibe 401 y pide autorizar todo de nuevo en vez de refrescarlo."""

        async def _initialize(self) -> None:
            await super()._initialize()
            vence = almacen.vencimiento()
            if vence is not None and self.context.current_tokens is not None:
                self.context.token_expiry_time = vence
            # Y dónde se refresca: sin la metadata descubierta antes, el SDK prueba `/token` en el servidor MCP.
            guardado = almacen.metadata()
            if guardado.get("metadata") and self.context.oauth_metadata is None:
                with contextlib.suppress(ValueError):
                    self.context.oauth_metadata = OAuthMetadata.model_validate(guardado["metadata"])
                    self.context.auth_server_url = guardado.get("auth_server_url")

    return _Proveedor(
        url,
        OAuthClientMetadata(client_name="Daimon", redirect_uris=[redirect_uri], token_endpoint_auth_method="none"),
        almacen,
        redirigir,
        esperar_vuelta,
    )


async def _llamar_mcp(
    url: str,
    *,
    almacen: _Almacen,
    redirect_uri: str,
    redirigir: Callable[[str], Awaitable[None]],
    esperar_vuelta: Callable[[], Awaitable[Any]],
    herramienta: str,
    argumentos: dict[str, Any],
    solo_si_lee: bool = False,
    salio: list[bool] | None = None,
) -> str:
    """Una llamada a una herramienta, en su propia sesión. El texto, cortado a `TOPE_RESULTADO`."""
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    proveedor = _proveedor(url, almacen, redirect_uri, redirigir, esperar_vuelta)
    async with (
        httpx2.AsyncClient(auth=proveedor, timeout=ESPERA_SERVIDOR) as http,
        streamable_http_client(url, http_client=http) as flujos,
        ClientSession(flujos[0], flujos[1]) as sesion,
    ):
        await sesion.initialize()
        if solo_si_lee:
            actual = next((h for h in (await sesion.list_tools()).tools if h.name == herramienta), None)
            anotaciones = (
                actual.annotations.model_dump(mode="json", exclude_none=True) if actual and actual.annotations else {}
            )
            if actual is None or not es_solo_lectura(anotaciones):
                raise ConexionInvalida(
                    "Esa herramienta ya no se declara de sólo lectura: hay que actualizar el servicio en Conexiones."
                )
        if salio is not None:
            salio.append(True)
        resultado = await sesion.call_tool(herramienta, argumentos)
    partes = []
    for bloque in resultado.content:
        texto = getattr(bloque, "text", None)
        partes.append(texto if isinstance(texto, str) else f"[{getattr(bloque, 'type', 'contenido')} sin texto]")
    texto = "\n".join(partes).strip() or "(sin resultado)"
    if len(texto) > TOPE_RESULTADO:
        texto = texto[:TOPE_RESULTADO] + "\n[…cortado]"
    return ("Error del servicio: " if resultado.is_error else "") + texto


async def _sesion_mcp(
    url: str,
    *,
    almacen: _Almacen,
    redirect_uri: str,
    redirigir: Callable[[str], Awaitable[None]],
    esperar_vuelta: Callable[[], Awaitable[Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Abre una sesión con el servidor (iniciando sesión si lo pide) y lista sus herramientas.

    Devuelve las herramientas y si el servidor anduvo sin pedir inicio de sesión.
    """
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    pidio_login = False

    async def redirigir_y_marcar(direccion: str) -> None:
        nonlocal pidio_login
        pidio_login = True
        await redirigir(direccion)

    proveedor = _proveedor(url, almacen, redirect_uri, redirigir_y_marcar, esperar_vuelta)
    async with (
        httpx2.AsyncClient(auth=proveedor, timeout=ESPERA_SERVIDOR) as http,
        streamable_http_client(url, http_client=http) as flujos,
        ClientSession(flujos[0], flujos[1]) as sesion,
    ):
        await sesion.initialize()
        respuesta = await sesion.list_tools()
        tiene_token = await almacen.get_tokens() is not None
    almacen.guardar_metadata(proveedor.context)
    herramientas = [
        {
            "name": h.name,
            "description": (h.description or "")[:500],
            "input_schema": h.input_schema,
            # Lo que el servidor dice de la herramienta (sólo lee, borra…): sirve para pedir aprobación.
            "annotations": h.annotations.model_dump(mode="json", exclude_none=True) if h.annotations else {},
        }
        for h in respuesta.tools[:MAX_HERRAMIENTAS]
    ]
    return herramientas, not (pidio_login or tiene_token)
