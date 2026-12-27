"""YouTube que maneja el canal: comentarios, videos, listas y subidas, siempre como propuesta."""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

pytest.importorskip("mcp")

from daimon_host.mcp_conexiones import ConexionInvalida, ResultadoIncierto, es_solo_lectura
from daimon_host.mcp_google import ALCANCES_ESCRITURA, HERRAMIENTAS
from tests.test_mcp_google import _cliente, _conectar, _fila, _Google

LEE = "https://www.googleapis.com/auth/youtube.readonly"
MANEJA = "https://www.googleapis.com/auth/youtube.force-ssl"
ESCRIBEN = {"responder_comentario", "editar_video", "crear_lista", "agregar_a_lista", "subir_video"}


class _Canal(_Google):
    def __init__(self) -> None:
        super().__init__()
        self.alcance = LEE
        self.escritos: list[tuple[str, str, dict]] = []
        self.cortar = False
        self.sin_permiso = False
        self.subido = b""

    def __call__(self, request: httpx.Request) -> httpx.Response:
        ruta = request.url.path
        if request.method in ("POST", "PUT") and ruta != "/token":
            self.pedidos.append(request)
            if self.cortar:
                raise httpx.ReadTimeout("cortado", request=request)
            if self.sin_permiso:
                return httpx.Response(403, json={"error": {"errors": [{"reason": "insufficientPermissions"}]}})
            if ruta == "/upload/youtube/v3/videos" and request.method == "POST":
                self.escritos.append(("subir", str(request.url.params), json.loads(request.content)))
                return httpx.Response(200, headers={"Location": "https://www.googleapis.com/upload/sesion-1"})
            if ruta == "/upload/sesion-1":
                self.subido = request.read()
                return httpx.Response(200, json={"id": "vid9", "status": {"privacyStatus": "private"}})
            cuerpo = json.loads(request.content)
            self.escritos.append((ruta.rsplit("/", 1)[1], str(request.url.params), cuerpo))
            return httpx.Response(200, json={"id": "nuevo1", **cuerpo})
        if ruta.endswith("/channels"):
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "UCmio",
                            "snippet": {"title": "Canal Daimon"},
                            "contentDetails": {"relatedPlaylists": {"uploads": "UUmio"}},
                            "statistics": {"subscriberCount": "12", "videoCount": "3", "viewCount": "99"},
                        }
                    ]
                },
            )
        if ruta.endswith("/commentThreads"):
            self.pedidos.append(request)
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "hilo1",
                            "snippet": {
                                "videoId": "abc",
                                "totalReplyCount": 2,
                                "topLevelComment": {
                                    "snippet": {
                                        "authorDisplayName": "Ana",
                                        "textOriginal": "¡Qué buen tema!",
                                        "likeCount": 4,
                                        "publishedAt": "2026-12-10T00:00:00Z",
                                    }
                                },
                            },
                        }
                    ]
                },
            )
        if ruta.endswith("/playlistItems") and request.url.params.get("playlistId") == "UUmio":
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "snippet": {
                                "title": "Mi primer video",
                                "publishedAt": "2026-12-01T00:00:00Z",
                                "resourceId": {"videoId": "vid1"},
                            }
                        }
                    ]
                },
            )
        if ruta.endswith("/videos") and request.url.params.get("id") == "vid1":
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "vid1",
                            "snippet": {
                                "title": "Viejo",
                                "description": "desc vieja",
                                "categoryId": "10",
                                "tags": ["a"],
                                "defaultLanguage": "es",
                            },
                        }
                    ]
                },
            )
        return super().__call__(request)


def _con_escritura(tmp_path: Path, google: _Canal):
    client, conexiones, abiertas = _cliente(tmp_path, google)
    client.__enter__()
    _conectar(client, "youtube")
    assert client.put("/v1/mcp/servers/youtube/permission", json={"permission": "escritura"}).status_code == 200
    google.alcance = f"{LEE} {MANEJA}"
    _conectar(client, "youtube")
    return client, conexiones, abiertas


def _llamar(client, conexiones, herramienta: str, args: dict) -> str:
    return client.portal.call(conexiones.llamar, "youtube", herramienta, args)


def test_the_tools_that_change_the_channel_are_not_read_only() -> None:
    youtube = {h["name"]: h for h in HERRAMIENTAS["youtube"]}
    assert set(youtube) >= ESCRIBEN
    for nombre, herramienta in youtube.items():
        assert es_solo_lectura(herramienta["annotations"]) is (nombre not in ESCRIBEN), nombre
    assert ALCANCES_ESCRITURA == {"youtube": MANEJA}


def test_reading_asks_only_to_read_and_writing_asks_to_manage_the_channel(tmp_path: Path) -> None:
    google = _Canal()
    client, _, abiertas = _cliente(tmp_path, google)
    with client:
        _conectar(client, "youtube")
        assert parse_qs(urlsplit(abiertas[-1]).query)["scope"] == [LEE]
        client.put("/v1/mcp/servers/youtube/permission", json={"permission": "escritura"})
        # Con «Leer y escribir» y el acceso viejo, la cajita pide actualizar.
        assert _fila(client, "youtube")["needs_reconnect"] is True
        google.alcance = f"{LEE} {MANEJA}"
        _conectar(client, "youtube")
        fila = _fila(client, "youtube")
    assert parse_qs(urlsplit(abiertas[-1]).query)["scope"] == [MANEJA]
    assert fila["needs_reconnect"] is False and fila["connected"]


def test_asking_to_write_without_the_permission_given_does_not_connect(tmp_path: Path) -> None:
    google = _Canal()
    client, _, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client, "youtube")
        client.put("/v1/mcp/servers/youtube/permission", json={"permission": "escritura"})
        fila = _conectar(client, "youtube")  # Google devuelve sólo lectura
    assert "permiso" in fila["error"]


def test_reads_my_channel_my_videos_and_the_comments(tmp_path: Path) -> None:
    google = _Canal()
    client, conexiones, _ = _cliente(tmp_path, google)
    with client:
        _conectar(client, "youtube")
        canal = _llamar(client, conexiones, "ver_mi_canal", {})
        videos = _llamar(client, conexiones, "ver_mis_videos", {})
        del_video = _llamar(client, conexiones, "ver_comentarios", {"video": "abc"})
        del_canal = _llamar(client, conexiones, "ver_comentarios", {})
    assert "Canal Daimon" in canal and "Suscriptores: 12" in canal and "id: UCmio" in canal
    assert "Mi primer video (2026-12-01) · id: vid1" in videos
    assert "Ana: ¡Qué buen tema! · 4 me gusta · 2 respuestas · video abc · id: hilo1" in del_video
    hilos = [p for p in google.pedidos if p.url.path.endswith("/commentThreads")]
    assert hilos[0].url.params["videoId"] == "abc"
    assert hilos[1].url.params["allThreadsRelatedToChannelId"] == "UCmio" and "Ana" in del_canal


def test_replies_edits_and_playlists_reach_youtube_as_asked(tmp_path: Path) -> None:
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    with client:
        r1 = _llamar(client, conexiones, "responder_comentario", {"id": "hilo1", "texto": "¡Gracias!"})
        r2 = _llamar(client, conexiones, "editar_video", {"id": "vid1", "titulo": "Nuevo"})
        r3 = _llamar(client, conexiones, "crear_lista", {"titulo": "Lo mejor"})
        r4 = _llamar(client, conexiones, "agregar_a_lista", {"lista": "PL1", "video": "vid1"})
    comentario, video, lista, item = google.escritos
    assert comentario[2] == {"snippet": {"parentId": "hilo1", "textOriginal": "¡Gracias!"}}
    # Lo que no se pidió cambiar queda como estaba: YouTube borra lo que no se manda.
    assert video[2]["id"] == "vid1" and video[2]["snippet"] == {
        "title": "Nuevo",
        "description": "desc vieja",
        "categoryId": "10",
        "tags": ["a"],
        "defaultLanguage": "es",
    }
    assert lista[2] == {"snippet": {"title": "Lo mejor", "description": ""}, "status": {"privacyStatus": "private"}}
    assert item[2] == {"snippet": {"playlistId": "PL1", "resourceId": {"kind": "youtube#video", "videoId": "vid1"}}}
    assert "Respondido" in r1 and "vid1" in r2 and "nuevo1" in r3 and "PL1" in r4


@pytest.mark.parametrize(
    ("herramienta", "args", "motivo"),
    [
        ("responder_comentario", {"id": "hilo1", "texto": "  "}, "texto"),
        ("responder_comentario", {"id": "../x", "texto": "hola"}, "id válido"),
        ("editar_video", {"id": "vid1"}, "qué cambiar"),
        ("editar_video", {"id": "vid1", "titulo": "a<b"}, "< ni >"),
        ("editar_video", {"id": "vid1", "titulo": "x" * 101}, "100"),
        ("crear_lista", {"titulo": "Lista", "privacidad": "todos"}, "privacidad"),
        ("agregar_a_lista", {"lista": "PL1", "video": "a/b"}, "id válido"),
    ],
)
def test_bad_writes_never_reach_youtube(tmp_path: Path, herramienta: str, args: dict, motivo: str) -> None:
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    with client:
        with pytest.raises(ConexionInvalida, match=motivo):
            _llamar(client, conexiones, herramienta, args)
    assert google.escritos == []


def test_a_write_cut_after_sending_is_uncertain_not_failed(tmp_path: Path) -> None:
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    google.cortar = True
    with client:
        with pytest.raises(ResultadoIncierto):
            _llamar(client, conexiones, "responder_comentario", {"id": "hilo1", "texto": "hola"})


def test_without_the_manage_permission_it_says_how_to_give_it(tmp_path: Path) -> None:
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    google.sin_permiso = True
    with client:
        with pytest.raises(ConexionInvalida, match="Actualizar"):
            _llamar(client, conexiones, "crear_lista", {"titulo": "x"})


def test_uploads_a_video_from_the_upload_folder_as_private(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from daimon_host import mcp_google

    carpeta = tmp_path / "subir"
    carpeta.mkdir()
    (carpeta / "tema.mp4").write_bytes(b"video" * 100)
    monkeypatch.setattr(mcp_google, "carpeta_subidas", lambda: carpeta)
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    with client:
        texto = _llamar(client, conexiones, "subir_video", {"archivo": "tema.mp4", "titulo": "Tema"})
    _, params, metadatos = google.escritos[0]
    assert "uploadType=resumable" in params
    assert metadatos == {"snippet": {"title": "Tema", "description": ""}, "status": {"privacyStatus": "private"}}
    assert google.subido == b"video" * 100 and "vid9" in texto and "privado" in texto


@pytest.mark.parametrize("archivo", ["../fuera.mp4", "/etc/passwd", "no-esta.mp4", "notas.txt", "enlace.mp4", ""])
def test_only_videos_inside_the_upload_folder_are_uploaded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, archivo: str
) -> None:
    from daimon_host import mcp_google

    carpeta = tmp_path / "subir"
    carpeta.mkdir()
    (tmp_path / "fuera.mp4").write_bytes(b"x")
    (carpeta / "notas.txt").write_text("x")
    (carpeta / "enlace.mp4").symlink_to(tmp_path / "fuera.mp4")
    monkeypatch.setattr(mcp_google, "carpeta_subidas", lambda: carpeta)
    google = _Canal()
    client, conexiones, _ = _con_escritura(tmp_path, google)
    with client:
        with pytest.raises(ConexionInvalida):
            _llamar(client, conexiones, "subir_video", {"archivo": archivo, "titulo": "Tema"})
    assert google.escritos == []
