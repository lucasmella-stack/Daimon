"""Google Calendar y YouTube en Conexiones, con el cliente de Google que ya usa Gmail.

Google no tiene un servidor MCP al que Daimon se pueda registrar solo, así que estas dos conexiones
no hablan MCP: el host inicia sesión con el cliente de Google cargado para Gmail (tipo «Escritorio»,
que acepta cualquier vuelta en 127.0.0.1), pide un solo permiso de sólo lectura por servicio y
ofrece herramientas propias con la misma forma que las de un servidor MCP. Así entran por el mismo
camino: la cajita en Conexiones, el permiso, la lista de las que corren solas y los bots.

El token de acceso se renueva solo con el de refresco. Si Google lo rechaza (`invalid_grant`), hay
que conectar de nuevo. Con la app de Google en modo «Prueba», Google vence el de refresco a los 7 días.
"""

from __future__ import annotations

import base64
import hashlib
import html
import logging
import re
import secrets
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

import httpx

from .mail.google import AUTH_URL, TOKEN_URL

logger = logging.getLogger(__name__)

CALENDARIO, YOUTUBE = "google-calendar", "youtube"
ALCANCES = {
    CALENDARIO: "https://www.googleapis.com/auth/calendar.readonly",
    YOUTUBE: "https://www.googleapis.com/auth/youtube.readonly",
}
#: Con «Leer y escribir», YouTube pide manejar el canal (comentar, editar, listas, subir). Calendar
#: todavía no tiene herramientas que escriban: sigue pidiendo sólo leer.
ALCANCES_ESCRITURA = {YOUTUBE: "https://www.googleapis.com/auth/youtube.force-ssl"}
_CALENDAR_API = "https://www.googleapis.com/calendar/v3"
_SUBIDA_API = "https://www.googleapis.com/upload/youtube/v3/videos"
_TIMEOUT_SUBIDA = httpx.Timeout(120.0, write=None)
_VIDEOS = (".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi")
_PRIVACIDADES = ("private", "unlisted", "public")
_YOUTUBE_API = "https://www.googleapis.com/youtube/v3"
_TIMEOUT = httpx.Timeout(20.0)
_MARGEN = 60.0
_SOLO_LEE = {"readOnlyHint": True}
_ESCRIBE = {"readOnlyHint": False, "destructiveHint": False}

_SIN_CLIENTE = "Primero cargá el cliente de Google en Conexiones → Correo (el mismo que usa Gmail)."
_SIN_GOOGLE = "No se pudo hablar con Google. Probá de nuevo en un rato."
_RECHAZADO = "Google no aceptó la autorización. Tocá Conectar otra vez."
_SIN_PERMISO = "Google no dio el permiso pedido. Tocá Conectar otra vez y aceptalo."
_RECONECTAR = "Google cortó el acceso: hay que conectar de nuevo este servicio en Conexiones."
_API_APAGADA = "La API de este servicio no está habilitada en el proyecto de Google."
_FALLO_API = "Google no devolvió lo pedido. Probá de nuevo en un rato."
_SIN_ESCRITURA = (
    "Esta cuenta no le dio a Daimon permiso de manejar el canal: en Conexiones → YouTube poné "
    "«Leer y escribir» y tocá Actualizar."
)
_SIN_CUOTA = "Se terminó la cuota de YouTube de hoy. Se renueva a la medianoche del Pacífico."
_INCIERTO = "Se cortó después de mandar el pedido: no se sabe si se hizo. Revisalo en YouTube."


class FalloGoogle(Exception):
    """Algo falló con Google. El texto es para la persona (y para el modelo): no lleva tokens."""


class IncertoGoogle(FalloGoogle):
    """Un pedido que cambia algo salió y se cortó: pudo haberse hecho."""


def carpeta_subidas() -> Path:
    """De dónde sube videos un bot: sólo de acá, y por nombre (`subir_video`)."""
    return Path.home() / "Daimon" / "YouTube"


def alcance(server_id: str, escribir: bool) -> str:
    """El permiso que se le pide a Google para un servicio."""
    return ALCANCES_ESCRITURA[server_id] if escribir and server_id in ALCANCES_ESCRITURA else ALCANCES[server_id]


def _texto(descripcion: str) -> dict[str, str]:
    return {"type": "string", "description": descripcion}


def _cantidad(tope: int) -> dict[str, Any]:
    return {"type": "integer", "minimum": 1, "maximum": tope, "description": f"Cuántos traer (hasta {tope})."}


def _herramienta(
    nombre: str,
    descripcion: str,
    propiedades: dict[str, Any],
    requeridas: list[str],
    *,
    escribe: bool = False,
) -> dict[str, Any]:
    return {
        "name": nombre,
        "description": descripcion,
        "input_schema": {"type": "object", "properties": propiedades, "required": requeridas},
        "annotations": dict(_ESCRIBE if escribe else _SOLO_LEE),
    }


HERRAMIENTAS: dict[str, list[dict[str, Any]]] = {
    CALENDARIO: [
        _herramienta("ver_calendarios", "Los calendarios de la cuenta, con su id.", {}, []),
        _herramienta(
            "ver_eventos",
            "Los eventos entre dos fechas, en orden. Sin fechas, los de los próximos 7 días.",
            {
                "desde": _texto("Desde cuándo: fecha (2026-12-13) o fecha y hora ISO. Sin esto, ahora."),
                "hasta": _texto("Hasta cuándo, igual que `desde`. Sin esto, 7 días después de `desde`."),
                "buscar": _texto("Texto a buscar en los eventos (opcional)."),
                "calendario": _texto("Id del calendario. Sin esto, el principal."),
                "cantidad": _cantidad(100),
            },
            [],
        ),
        _herramienta(
            "ver_evento",
            "Un evento entero: descripción, lugar, invitados y enlace.",
            {"id": _texto("Id del evento, de ver_eventos."), "calendario": _texto("Id del calendario (opcional).")},
            ["id"],
        ),
    ],
    YOUTUBE: [
        _herramienta(
            "buscar_videos",
            "Busca videos en YouTube.",
            {"buscar": _texto("Qué buscar."), "cantidad": _cantidad(25)},
            ["buscar"],
        ),
        _herramienta(
            "ver_video",
            "Un video: título, canal, duración, vistas y descripción.",
            {"id": _texto("Id del video.")},
            ["id"],
        ),
        _herramienta(
            "ver_suscripciones", "Los canales a los que está suscripta la cuenta.", {"cantidad": _cantidad(50)}, []
        ),
        _herramienta("ver_mis_listas", "Las listas de reproducción de la cuenta.", {"cantidad": _cantidad(50)}, []),
        _herramienta(
            "ver_lista",
            "Los videos de una lista de reproducción.",
            {"id": _texto("Id de la lista, de ver_mis_listas."), "cantidad": _cantidad(50)},
            ["id"],
        ),
        _herramienta("ver_mi_canal", "El canal de la cuenta: nombre, id, suscriptores, videos y vistas.", {}, []),
        _herramienta(
            "ver_mis_videos",
            "Los videos subidos por la cuenta, del más nuevo al más viejo.",
            {"cantidad": _cantidad(50)},
            [],
        ),
        _herramienta(
            "ver_comentarios",
            "Los comentarios de un video o, sin video, los más nuevos de todo el canal. Cada uno con su id para responder.",
            {"video": _texto("Id del video (opcional)."), "cantidad": _cantidad(100)},
            [],
        ),
        _herramienta(
            "responder_comentario",
            "Responde un comentario con la cuenta. Queda público.",
            {"id": _texto("Id del comentario, de ver_comentarios."), "texto": _texto("La respuesta.")},
            ["id", "texto"],
            escribe=True,
        ),
        _herramienta(
            "editar_video",
            "Cambia el título, la descripción o las etiquetas de un video de la cuenta. Lo que no se pasa queda igual.",
            {
                "id": _texto("Id del video."),
                "titulo": _texto("Título nuevo (hasta 100 caracteres)."),
                "descripcion": _texto("Descripción nueva (hasta 5000 caracteres)."),
                "etiquetas": {"type": "array", "items": {"type": "string"}, "description": "Etiquetas nuevas."},
            },
            ["id"],
            escribe=True,
        ),
        _herramienta(
            "crear_lista",
            "Crea una lista de reproducción. Nace privada salvo que se pida otra cosa.",
            {
                "titulo": _texto("Título."),
                "descripcion": _texto("Descripción (opcional)."),
                "privacidad": _texto("private, unlisted o public. Sin esto, private."),
            },
            ["titulo"],
            escribe=True,
        ),
        _herramienta(
            "agregar_a_lista",
            "Agrega un video a una lista de la cuenta.",
            {"lista": _texto("Id de la lista."), "video": _texto("Id del video.")},
            ["lista", "video"],
            escribe=True,
        ),
        _herramienta(
            "subir_video",
            "Sube un video de la carpeta ~/Daimon/YouTube de la compu. Nace privado salvo que se pida otra cosa.",
            {
                "archivo": _texto("Nombre del archivo dentro de ~/Daimon/YouTube (ej. tema.mp4)."),
                "titulo": _texto("Título (hasta 100 caracteres)."),
                "descripcion": _texto("Descripción (opcional)."),
                "privacidad": _texto("private, unlisted o public. Sin esto, private."),
            },
            ["archivo", "titulo"],
            escribe=True,
        ),
    ],
}


def _pkce() -> tuple[str, str]:
    verificador = secrets.token_urlsafe(64)
    desafio = base64.urlsafe_b64encode(hashlib.sha256(verificador.encode()).digest()).rstrip(b"=").decode()
    return verificador, desafio


class GoogleServicios:
    """Iniciar sesión, renovar el acceso y llamar las herramientas de Calendar y YouTube."""

    def __init__(
        self,
        cliente: Callable[[], tuple[str, str] | None],
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        now: Callable[[], float] = time.time,
    ) -> None:
        self._cliente = cliente
        self._transport = transport
        self._now = now

    def _id_y_secreto(self) -> tuple[str, str]:
        try:
            datos = self._cliente()
        except Exception:  # noqa: BLE001 - bóveda cerrada o rota: el mensaje es el mismo
            datos = None
        if not datos:
            raise FalloGoogle(_SIN_CLIENTE)
        return datos

    def empezar(self, server_id: str, redirect_uri: str, *, escribir: bool = False) -> tuple[str, str, str]:
        """(dirección para autorizar, state, verificador PKCE)."""
        client_id, _ = self._id_y_secreto()
        verificador, desafio = _pkce()
        estado = secrets.token_urlsafe(32)
        query = urlencode(
            {
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": alcance(server_id, escribir),
                "state": estado,
                "code_challenge": desafio,
                "code_challenge_method": "S256",
                "access_type": "offline",
                # El selector de cuentas: sin él, Google entra solo con la cuenta abierta y no se
                # puede conectar otra (la del canal de Daimon, por ejemplo).
                "prompt": "select_account consent",
            }
        )
        return f"{AUTH_URL}?{query}", estado, verificador

    async def terminar(
        self, server_id: str, code: str, verificador: str, redirect_uri: str, *, escribir: bool = False
    ) -> tuple[dict[str, Any], float]:
        """Canjea el código. (tokens, vencimiento absoluto). Sin el permiso o sin refresco, falla."""
        client_id, secreto = self._id_y_secreto()
        datos = await self._token(
            {
                "client_id": client_id,
                "client_secret": secreto,
                "code": code,
                "code_verifier": verificador,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
            rechazo=_RECHAZADO,
        )
        if alcance(server_id, escribir) not in str(datos.get("scope", "")).split():
            raise FalloGoogle(_SIN_PERMISO)
        if not isinstance(datos.get("refresh_token"), str):
            raise FalloGoogle(_SIN_PERMISO)
        tokens = {
            "access_token": datos["access_token"],
            "refresh_token": datos["refresh_token"],
            "token_type": "Bearer",
            # Lo que Google dio de verdad: con esto la cajita sabe si falta actualizar para escribir.
            "scope": str(datos.get("scope", "")),
        }
        return tokens, self._now() + _segundos(datos)

    async def acceso(self, tokens: dict[str, Any], vence: Any) -> tuple[str, tuple[dict[str, Any], float] | None]:
        """El token para llamar. Si venció, lo renueva: (token, (tokens nuevos, vencimiento)) para guardar."""
        if isinstance(vence, (int, float)) and self._now() < vence - _MARGEN and tokens.get("access_token"):
            return str(tokens["access_token"]), None
        refresco = tokens.get("refresh_token")
        if not isinstance(refresco, str):
            raise FalloGoogle(_RECONECTAR)
        client_id, secreto = self._id_y_secreto()
        datos = await self._token(
            {
                "client_id": client_id,
                "client_secret": secreto,
                "refresh_token": refresco,
                "grant_type": "refresh_token",
            },
            rechazo=_RECONECTAR,
        )
        nuevos = {**tokens, "access_token": datos["access_token"]}
        return str(datos["access_token"]), (nuevos, self._now() + _segundos(datos))

    async def cuenta(self, server_id: str, token: str) -> str | None:
        """El nombre de la cuenta conectada: el canal en YouTube, el correo en Calendar. None si no se sabe."""
        try:
            if server_id == YOUTUBE:
                datos = await self._get(f"{_YOUTUBE_API}/channels", {"part": "snippet", "mine": "true"}, token)
                items = datos.get("items") or []
                nombre = ((items[0] if items else {}).get("snippet") or {}).get("title")
            else:
                nombre = (await self._get(f"{_CALENDAR_API}/calendars/primary", {}, token)).get("id")
        except FalloGoogle as exc:
            logger.warning("Google: no se supo el nombre de la cuenta de %s (%s)", server_id, exc)
            return None
        return html.unescape(nombre)[:80] if isinstance(nombre, str) and nombre.strip() else None

    async def llamar(self, server_id: str, herramienta: str, argumentos: dict[str, Any], token: str) -> str:
        if not any(h["name"] == herramienta for h in HERRAMIENTAS.get(server_id, [])):
            raise FalloGoogle(f"Este servicio no tiene la herramienta «{herramienta}».")
        args = argumentos if isinstance(argumentos, dict) else {}
        return await getattr(self, f"_{herramienta}")(args, token)

    # --- Google -----------------------------------------------------------------------------------

    def _http(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=self._transport, timeout=_TIMEOUT)

    async def _token(self, cuerpo: dict[str, str], *, rechazo: str) -> dict[str, Any]:
        try:
            async with self._http() as http:
                respuesta = await http.post(TOKEN_URL, data=cuerpo)
        except httpx.HTTPError:
            raise FalloGoogle(_SIN_GOOGLE) from None
        datos = _json(respuesta)
        if respuesta.status_code != 200 or not isinstance(datos.get("access_token"), str):
            raise FalloGoogle(rechazo if respuesta.status_code < 500 else _SIN_GOOGLE)
        return datos

    async def _get(self, url: str, params: dict[str, Any], token: str) -> dict[str, Any]:
        try:
            async with self._http() as http:
                respuesta = await http.get(url, params=params, headers={"Authorization": f"Bearer {token}"})
        except httpx.HTTPError:
            raise FalloGoogle(_SIN_GOOGLE) from None
        return _respuesta(respuesta)

    async def _enviar(
        self, metodo: str, url: str, params: dict[str, Any], cuerpo: dict[str, Any], token: str
    ) -> dict[str, Any]:
        """Un pedido que cambia algo. Si se corta después de salir, `IncertoGoogle`: no se reintenta."""
        try:
            async with self._http() as http:
                respuesta = await http.request(
                    metodo, url, params=params, json=cuerpo, headers={"Authorization": f"Bearer {token}"}
                )
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise FalloGoogle(_SIN_GOOGLE) from None
        except httpx.HTTPError:
            raise IncertoGoogle(_INCIERTO) from None
        return _respuesta(respuesta)

    # --- Calendar ---------------------------------------------------------------------------------

    async def _ver_calendarios(self, _args: dict[str, Any], token: str) -> str:
        datos = await self._get(f"{_CALENDAR_API}/users/me/calendarList", {"maxResults": 100}, token)
        filas = [
            f"{c.get('summary') or '(sin nombre)'}{' (principal)' if c.get('primary') else ''} · id: {c.get('id')}"
            for c in datos.get("items") or []
        ]
        return "\n".join(filas) or "No hay calendarios."

    async def _ver_eventos(self, args: dict[str, Any], token: str) -> str:
        desde = _fecha(args.get("desde")) or datetime.now().astimezone()
        hasta = _fecha(args.get("hasta")) or desde + timedelta(days=7)
        params: dict[str, Any] = {
            "timeMin": desde.isoformat(),
            "timeMax": hasta.isoformat(),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": _tope(args.get("cantidad"), 100, 25),
        }
        if isinstance(args.get("buscar"), str) and args["buscar"].strip():
            params["q"] = args["buscar"].strip()
        datos = await self._get(f"{_CALENDAR_API}/calendars/{_calendario(args)}/events", params, token)
        filas = []
        for evento in datos.get("items") or []:
            lugar = f" · {evento['location']}" if evento.get("location") else ""
            filas.append(
                f"{_cuando(evento.get('start'))} → {_cuando(evento.get('end'))} · "
                f"{evento.get('summary') or '(sin título)'}{lugar} · id: {evento.get('id')}"
            )
        return "\n".join(filas) or f"No hay eventos entre {desde:%Y-%m-%d %H:%M} y {hasta:%Y-%m-%d %H:%M}."

    async def _ver_evento(self, args: dict[str, Any], token: str) -> str:
        evento = await self._get(f"{_CALENDAR_API}/calendars/{_calendario(args)}/events/{_id(args)}", {}, token)
        invitados = [a.get("email") for a in evento.get("attendees") or [] if a.get("email")]
        partes = [
            f"{evento.get('summary') or '(sin título)'}",
            f"Cuándo: {_cuando(evento.get('start'))} → {_cuando(evento.get('end'))}",
            f"Lugar: {evento['location']}" if evento.get("location") else "",
            f"Invitados ({len(invitados)}): {', '.join(invitados[:20])}" if invitados else "",
            f"Enlace: {evento['htmlLink']}" if evento.get("htmlLink") else "",
            str(evento.get("description") or "")[:2000],
        ]
        return "\n".join(p for p in partes if p)

    # --- YouTube ----------------------------------------------------------------------------------

    async def _buscar_videos(self, args: dict[str, Any], token: str) -> str:
        buscar = args.get("buscar")
        if not isinstance(buscar, str) or not buscar.strip():
            raise FalloGoogle("Falta qué buscar.")
        params = {
            "part": "snippet",
            "type": "video",
            "q": buscar.strip(),
            "maxResults": _tope(args.get("cantidad"), 25, 10),
        }
        datos = await self._get(f"{_YOUTUBE_API}/search", params, token)
        filas = []
        for item in datos.get("items") or []:
            video = (item.get("id") or {}).get("videoId")
            s = item.get("snippet") or {}
            filas.append(
                f"{html.unescape(s.get('title', ''))} — {html.unescape(s.get('channelTitle', ''))} "
                f"({str(s.get('publishedAt', ''))[:10]}) https://youtu.be/{video}"
            )
        return "\n".join(filas) or "No encontré videos."

    async def _ver_video(self, args: dict[str, Any], token: str) -> str:
        params = {"part": "snippet,contentDetails,statistics", "id": _id(args)}
        items = (await self._get(f"{_YOUTUBE_API}/videos", params, token)).get("items") or []
        if not items:
            raise FalloGoogle("Google no encontró eso: revisá el id.")
        v = items[0]
        s, d, e = v.get("snippet") or {}, v.get("contentDetails") or {}, v.get("statistics") or {}
        return "\n".join(
            [
                f"{s.get('title', '')} — {s.get('channelTitle', '')} ({str(s.get('publishedAt', ''))[:10]})",
                f"Duración: {d.get('duration', '?')} · Vistas: {e.get('viewCount', '?')} · Me gusta: {e.get('likeCount', '?')}",
                f"https://youtu.be/{v.get('id')}",
                str(s.get("description") or "")[:2000],
            ]
        )

    async def _ver_suscripciones(self, args: dict[str, Any], token: str) -> str:
        params = {
            "part": "snippet",
            "mine": "true",
            "order": "alphabetical",
            "maxResults": _tope(args.get("cantidad"), 50, 50),
        }
        datos = await self._get(f"{_YOUTUBE_API}/subscriptions", params, token)
        filas = [
            f"{(i.get('snippet') or {}).get('title', '')} · canal: {((i.get('snippet') or {}).get('resourceId') or {}).get('channelId')}"
            for i in datos.get("items") or []
        ]
        return "\n".join(filas) or "No hay suscripciones."

    async def _ver_mis_listas(self, args: dict[str, Any], token: str) -> str:
        params = {"part": "snippet,contentDetails", "mine": "true", "maxResults": _tope(args.get("cantidad"), 50, 50)}
        datos = await self._get(f"{_YOUTUBE_API}/playlists", params, token)
        filas = [
            f"{(i.get('snippet') or {}).get('title', '')} ({(i.get('contentDetails') or {}).get('itemCount', '?')} videos) · id: {i.get('id')}"
            for i in datos.get("items") or []
        ]
        return "\n".join(filas) or "No hay listas."

    async def _ver_lista(self, args: dict[str, Any], token: str) -> str:
        params = {"part": "snippet", "playlistId": _id(args), "maxResults": _tope(args.get("cantidad"), 50, 25)}
        datos = await self._get(f"{_YOUTUBE_API}/playlistItems", params, token)
        filas = []
        for item in datos.get("items") or []:
            s = item.get("snippet") or {}
            video = (s.get("resourceId") or {}).get("videoId")
            filas.append(f"{s.get('title', '')} — {s.get('videoOwnerChannelTitle', '')} https://youtu.be/{video}")
        return "\n".join(filas) or "La lista está vacía."

    async def _mi_canal(self, token: str) -> dict[str, Any]:
        params = {"part": "snippet,contentDetails,statistics", "mine": "true"}
        items = (await self._get(f"{_YOUTUBE_API}/channels", params, token)).get("items") or []
        if not items:
            raise FalloGoogle("Esta cuenta de Google no tiene canal de YouTube.")
        return items[0]

    async def _ver_mi_canal(self, _args: dict[str, Any], token: str) -> str:
        canal = await self._mi_canal(token)
        s, e = canal.get("snippet") or {}, canal.get("statistics") or {}
        return (
            f"{html.unescape(s.get('title', ''))} · id: {canal.get('id')}\n"
            f"Suscriptores: {e.get('subscriberCount', '?')} · Videos: {e.get('videoCount', '?')} · "
            f"Vistas: {e.get('viewCount', '?')}\nhttps://www.youtube.com/channel/{canal.get('id')}"
        )

    async def _ver_mis_videos(self, args: dict[str, Any], token: str) -> str:
        subidos = ((await self._mi_canal(token)).get("contentDetails") or {}).get("relatedPlaylists", {}).get("uploads")
        if not subidos:
            return "El canal no tiene videos."
        params = {"part": "snippet", "playlistId": subidos, "maxResults": _tope(args.get("cantidad"), 50, 25)}
        datos = await self._get(f"{_YOUTUBE_API}/playlistItems", params, token)
        filas = []
        for item in datos.get("items") or []:
            s = item.get("snippet") or {}
            video = (s.get("resourceId") or {}).get("videoId")
            filas.append(f"{html.unescape(s.get('title', ''))} ({str(s.get('publishedAt', ''))[:10]}) · id: {video}")
        return "\n".join(filas) or "El canal no tiene videos."

    async def _ver_comentarios(self, args: dict[str, Any], token: str) -> str:
        params: dict[str, Any] = {
            "part": "snippet",
            "order": "time",
            "textFormat": "plainText",
            "maxResults": _tope(args.get("cantidad"), 100, 20),
        }
        if args.get("video") not in (None, ""):
            params["videoId"] = _id({"id": args.get("video")})
        else:
            params["allThreadsRelatedToChannelId"] = (await self._mi_canal(token)).get("id")
        datos = await self._get(f"{_YOUTUBE_API}/commentThreads", params, token)
        filas = []
        for hilo in datos.get("items") or []:
            s = hilo.get("snippet") or {}
            c = (s.get("topLevelComment") or {}).get("snippet") or {}
            texto = " ".join(str(c.get("textOriginal") or c.get("textDisplay") or "").split())[:500]
            filas.append(
                f"{c.get('authorDisplayName', '?')}: {texto} · {c.get('likeCount', 0)} me gusta · "
                f"{s.get('totalReplyCount', 0)} respuestas · video {s.get('videoId')} · id: {hilo.get('id')}"
            )
        return "\n".join(filas) or "No hay comentarios."

    async def _responder_comentario(self, args: dict[str, Any], token: str) -> str:
        id_ = _id(args)
        texto = _escrito(args.get("texto"), "la respuesta", 10_000)
        cuerpo = {"snippet": {"parentId": id_, "textOriginal": texto}}
        datos = await self._enviar("POST", f"{_YOUTUBE_API}/comments", {"part": "snippet"}, cuerpo, token)
        return f"Respondido. Id de la respuesta: {datos.get('id')}"

    async def _editar_video(self, args: dict[str, Any], token: str) -> str:
        id_ = _id(args)
        cambios: dict[str, Any] = {}
        if args.get("titulo") is not None:
            cambios["title"] = _escrito(args.get("titulo"), "el título", 100, sin_marcas=True)
        if args.get("descripcion") is not None:
            cambios["description"] = _escrito(
                args.get("descripcion"), "la descripción", 5000, vacio=True, sin_marcas=True
            )
        if args.get("etiquetas") is not None:
            etiquetas = args["etiquetas"]
            if not isinstance(etiquetas, list) or not all(isinstance(e, str) for e in etiquetas):
                raise FalloGoogle("Las etiquetas van como una lista de textos.")
            cambios["tags"] = [e.strip() for e in etiquetas if e.strip()][:50]
        if not cambios:
            raise FalloGoogle("Falta qué cambiar: título, descripción o etiquetas.")
        items = (await self._get(f"{_YOUTUBE_API}/videos", {"part": "snippet", "id": id_}, token)).get("items") or []
        if not items:
            raise FalloGoogle("Google no encontró ese video en la cuenta.")
        viejo = items[0].get("snippet") or {}
        # YouTube borra lo que no se manda: se reenvía lo que había, con los cambios encima.
        snippet = {k: viejo[k] for k in ("title", "description", "categoryId", "tags", "defaultLanguage") if k in viejo}
        snippet.update(cambios)
        await self._enviar("PUT", f"{_YOUTUBE_API}/videos", {"part": "snippet"}, {"id": id_, "snippet": snippet}, token)
        return f"Video actualizado: https://youtu.be/{id_}"

    async def _crear_lista(self, args: dict[str, Any], token: str) -> str:
        cuerpo = {
            "snippet": {
                "title": _escrito(args.get("titulo"), "el título", 150, sin_marcas=True),
                "description": _escrito(
                    args.get("descripcion") or "", "la descripción", 5000, vacio=True, sin_marcas=True
                ),
            },
            "status": {"privacyStatus": _privacidad(args)},
        }
        datos = await self._enviar("POST", f"{_YOUTUBE_API}/playlists", {"part": "snippet,status"}, cuerpo, token)
        return f"Lista creada ({cuerpo['status']['privacyStatus']}) · id: {datos.get('id')}"

    async def _agregar_a_lista(self, args: dict[str, Any], token: str) -> str:
        lista, video = _id({"id": args.get("lista")}), _id({"id": args.get("video")})
        cuerpo = {"snippet": {"playlistId": lista, "resourceId": {"kind": "youtube#video", "videoId": video}}}
        await self._enviar("POST", f"{_YOUTUBE_API}/playlistItems", {"part": "snippet"}, cuerpo, token)
        return f"Agregado: el video {video} está en la lista {lista}."

    async def _subir_video(self, args: dict[str, Any], token: str) -> str:
        archivo = _archivo_para_subir(args.get("archivo"))
        metadatos = {
            "snippet": {
                "title": _escrito(args.get("titulo"), "el título", 100, sin_marcas=True),
                "description": _escrito(
                    args.get("descripcion") or "", "la descripción", 5000, vacio=True, sin_marcas=True
                ),
            },
            "status": {"privacyStatus": _privacidad(args)},
        }
        tamano = archivo.stat().st_size
        cabeceras = {"X-Upload-Content-Length": str(tamano), "X-Upload-Content-Type": "video/*"}
        # 1) Se abre la subida (todavía no se subió nada: un corte acá es «no se hizo»).
        try:
            async with self._http() as http:
                apertura = await http.post(
                    _SUBIDA_API,
                    params={"uploadType": "resumable", "part": "snippet,status"},
                    json=metadatos,
                    headers={"Authorization": f"Bearer {token}", **cabeceras},
                )
        except httpx.HTTPError:
            raise FalloGoogle(_SIN_GOOGLE) from None
        _respuesta(apertura)
        destino = apertura.headers.get("location", "")
        if not destino.startswith("https://www.googleapis.com/upload/"):
            raise FalloGoogle(_FALLO_API)

        async def trozos() -> Any:
            with archivo.open("rb") as video:
                while trozo := video.read(1 << 20):
                    yield trozo

        # 2) Se manda el video. Un corte acá pudo dejarlo subido: es incierto.
        try:
            async with httpx.AsyncClient(transport=self._transport, timeout=_TIMEOUT_SUBIDA) as http:
                respuesta = await http.put(
                    destino,
                    content=trozos(),
                    headers={"Authorization": f"Bearer {token}", "Content-Length": str(tamano)},
                )
        except httpx.HTTPError:
            raise IncertoGoogle(_INCIERTO) from None
        datos = _respuesta(respuesta)
        privacidad = (datos.get("status") or {}).get("privacyStatus") or metadatos["status"]["privacyStatus"]
        legible = {"private": "privado", "unlisted": "oculto", "public": "público"}.get(privacidad, privacidad)
        return f"Subido ({legible}): https://youtu.be/{datos.get('id')} · id: {datos.get('id')}"


def _respuesta(respuesta: httpx.Response) -> dict[str, Any]:
    """Lo que devolvió Google, o su error como texto para la persona (nunca el cuerpo entero)."""
    datos = _json(respuesta)
    if respuesta.status_code in (200, 201):
        return datos
    razones = {
        str(e.get("reason"))
        for e in ((datos.get("error") or {}) if isinstance(datos.get("error"), dict) else {}).get("errors") or []
        if isinstance(e, dict)
    }
    if respuesta.status_code == 401:
        raise FalloGoogle(_RECONECTAR)
    if "accessNotConfigured" in razones or "accessNotConfigured" in respuesta.text:
        raise FalloGoogle(_API_APAGADA)
    if razones & {"insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}:
        raise FalloGoogle(_SIN_ESCRITURA)
    if razones & {"quotaExceeded", "uploadLimitExceeded", "dailyLimitExceeded"}:
        raise FalloGoogle(_SIN_CUOTA)
    if respuesta.status_code == 404:
        raise FalloGoogle("Google no encontró eso: revisá el id.")
    if respuesta.status_code == 400 or respuesta.status_code == 403:
        motivo = next((r for r in sorted(razones) if re.fullmatch(r"[A-Za-z]{1,60}", r)), "")
        raise FalloGoogle(f"YouTube no aceptó el pedido{f' ({motivo})' if motivo else ''}.")
    raise FalloGoogle(_FALLO_API)


def _json(respuesta: httpx.Response) -> dict[str, Any]:
    try:
        datos = respuesta.json()
    except ValueError:
        return {}
    return datos if isinstance(datos, dict) else {}


def _segundos(datos: dict[str, Any]) -> float:
    valor = datos.get("expires_in")
    return float(valor) if isinstance(valor, (int, float)) and valor > 0 else 3600.0


def _tope(valor: Any, tope: int, defecto: int) -> int:
    return max(1, min(tope, valor)) if isinstance(valor, int) and not isinstance(valor, bool) else defecto


#: Los ids de Google (eventos, videos, listas) son letras, números, «_» y «-». Cualquier otra cosa
#: (/, ?, #, %, espacios) cambiaría la dirección que se le pide a Google: no se manda.
_ID = re.compile(r"[A-Za-z0-9_-]{1,256}")


def _id(args: dict[str, Any]) -> str:
    valor = args.get("id")
    if not isinstance(valor, str) or not _ID.fullmatch(valor.strip()):
        raise FalloGoogle("Falta un id válido.")
    return valor.strip()


def _escrito(valor: Any, que: str, tope: int, *, vacio: bool = False, sin_marcas: bool = False) -> str:
    """Un texto para YouTube, con sus límites. YouTube rechaza < y > en títulos y descripciones."""
    if not isinstance(valor, str) or (not valor.strip() and not vacio):
        raise FalloGoogle(f"Falta {que} (un texto).")
    texto = valor.strip()
    if len(texto) > tope:
        raise FalloGoogle(f"{que.capitalize()} pasa de {tope} caracteres.")
    if sin_marcas and ("<" in texto or ">" in texto):
        raise FalloGoogle(f"YouTube no acepta < ni > en {que}.")
    return texto


def _privacidad(args: dict[str, Any]) -> str:
    valor = args.get("privacidad")
    if valor in (None, ""):
        return "private"
    if valor not in _PRIVACIDADES:
        raise FalloGoogle("La privacidad es private, unlisted o public.")
    return str(valor)


def _archivo_para_subir(valor: Any) -> Path:
    """Un video por su nombre dentro de la carpeta de subidas: nada de rutas, enlaces ni otras extensiones."""
    carpeta = carpeta_subidas()
    if not isinstance(valor, str) or not valor.strip() or "/" in valor or "\\" in valor or valor.startswith("."):
        raise FalloGoogle(f"Pasá sólo el nombre de un video que esté en {carpeta}.")
    nombre = valor.strip()
    if not nombre.lower().endswith(_VIDEOS):
        raise FalloGoogle(f"«{nombre}» no es un video ({', '.join(_VIDEOS)}).")
    ruta = carpeta / nombre
    if ruta.is_symlink() or not ruta.is_file() or ruta.resolve().parent != carpeta.resolve():
        raise FalloGoogle(f"No encuentro «{nombre}» en {carpeta}.")
    return ruta


def _calendario(args: dict[str, Any]) -> str:
    valor = args.get("calendario")
    if not isinstance(valor, str) or not valor.strip():
        return "primary"
    if "/" in valor or valor.strip() in (".", ".."):
        raise FalloGoogle("Ese id de calendario no es válido.")
    return quote(valor.strip(), safe="@")


def _fecha(valor: Any) -> datetime | None:
    """Una fecha (2026-12-13) o fecha y hora ISO; sin zona, la de la compu."""
    if not isinstance(valor, str) or not valor.strip():
        return None
    try:
        fecha = datetime.fromisoformat(valor.strip().replace("Z", "+00:00"))
    except ValueError:
        raise FalloGoogle(f"No entiendo la fecha «{valor}»: usá 2026-12-13 o 2026-12-13T10:00.") from None
    return fecha if fecha.tzinfo else fecha.astimezone()


def _cuando(momento: Any) -> str:
    if not isinstance(momento, dict):
        return "?"
    return str(momento.get("dateTime") or momento.get("date") or "?")
