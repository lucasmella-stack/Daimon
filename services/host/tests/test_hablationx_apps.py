"""Abrir apps sin mirar la pantalla: el camino rápido de Hablationx.

«le pedí que abriera Chrome y se quedó tildado ahí dando vueltas». Pidió un enfoque
híbrido, como los bots de las empresas que siguen un flujo y usan la IA de respaldo: lo que está en el
escritorio se mapea y se abre directo; el modelo con la pantalla queda para lo que no está mapeado.
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

import pytest
from test_hablationx_loop import FakeSource, RecordingHands, ScriptedModel, wait_event

from daimon_host.hablationx.apps import (
    AppLauncher,
    find_apps,
    load_apps,
    normalize,
    open_request,
    search_parts,
    search_request,
    site_url,
)
from daimon_host.hablationx.evidence import EvidenceLedger
from daimon_host.hablationx.input import ActionPlayer
from daimon_host.hablationx.overlay import NullOverlay
from daimon_host.hablationx.policy import HablationxPolicy
from daimon_host.hablationx.protocol import ACTING_TOOLS, SYSTEM_PROMPT, TOOLS
from daimon_host.hablationx.session import HablationxSession, SessionConfig

DESKTOP = {
    "chromium_chromium.desktop": "Name=Chromium\nGenericName=Web Browser\nGenericName[es]=Navegador web\nExec=chromium %U",
    "firefox_firefox.desktop": "Name=Firefox Web Browser\nName[es]=Navegador web Firefox\nGenericName[es]=Navegador web\nExec=firefox %u",
    "org.gnome.Nautilus.desktop": "Name=Files\nName[es]=Archivos\nKeywords=folder;carpeta;explorador;\nExec=nautilus --new-window %U",
    "code.desktop": "Name=Visual Studio Code\nKeywords=vscode;\nExec=/usr/share/code/code %F",
    "oculta.desktop": "Name=Oculta\nNoDisplay=true\nExec=oculta",
    "enlace.desktop": "Name=Enlace\nType=Link\nURL=https://example.com",
}


def _write_apps(root: Path) -> Path:
    folder = root / "applications"
    folder.mkdir()
    for name, body in DESKTOP.items():
        kind = "" if "Type=" in body else "Type=Application\n"
        (folder / name).write_text(f"[Desktop Entry]\n{kind}{body}\n", encoding="utf-8")
    return folder


@pytest.fixture
def apps(tmp_path):
    return load_apps([_write_apps(tmp_path)])


def test_el_catalogo_sale_de_los_lanzadores_y_saltea_los_ocultos(apps):
    ids = {app.id for app in apps}
    assert ids == {"chromium_chromium", "firefox_firefox", "org.gnome.Nautilus", "code"}
    nautilus = next(app for app in apps if app.id == "org.gnome.Nautilus")
    assert nautilus.name == "Archivos", "el nombre en castellano gana"


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("chrome", "chromium_chromium"),
        ("Chromium", "chromium_chromium"),
        ("archivos", "org.gnome.Nautilus"),
        ("el explorador de archivos", "org.gnome.Nautilus"),
        ("vscode", "code"),
        ("visual studio", "code"),
        ("FIREFOX", "firefox_firefox"),
    ],
)
def test_encuentra_la_app_por_nombre_alias_o_palabra_clave(apps, query, expected):
    found = find_apps(apps, query)
    assert [app.id for app in found] == [expected]


def test_un_nombre_que_le_sirve_a_dos_no_elige_a_ciegas(apps):
    assert {app.id for app in find_apps(apps, "navegador")} == {"chromium_chromium", "firefox_firefox"}


def test_un_alias_sin_su_app_no_abre_otra_que_se_le_parezca(tmp_path):
    folder = tmp_path / "applications"
    folder.mkdir()
    (folder / "claude.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Claude\nKeywords=code;ai;\nExec=claude\n", encoding="utf-8"
    )
    assert find_apps(load_apps([folder]), "code") == []


def test_un_lanzador_que_no_abre_nada_no_cuenta(tmp_path):
    folder = tmp_path / "applications"
    folder.mkdir()
    for name, command in (("chromium_chromium", "chromium %U"), ("chromium_daemon", "/usr/bin/false")):
        (folder / f"{name}.desktop").write_text(
            f"[Desktop Entry]\nType=Application\nName=Chromium\nExec={command}\n", encoding="utf-8"
        )
    assert [app.id for app in find_apps(load_apps([folder]), "chromium")] == ["chromium_chromium"]


@pytest.mark.parametrize("query", ["oculta", "spotify", ""])
def test_lo_que_no_esta_instalado_no_aparece(apps, query):
    assert find_apps(apps, query) == []


@pytest.mark.parametrize(
    ("text", "wanted"),
    [
        ("Abrí Chrome", "chrome"),
        ("abrí chrome.", "chrome"),
        ("Daimon, abrime el navegador por favor", "navegador"),
        ("abrir los archivos", "archivos"),
        ("¿Podés abrir Firefox?", "firefox"),
        ("Lanzá Visual Studio Code", "visual studio code"),
    ],
)
def test_reconoce_un_pedido_de_abrir_una_app(text, wanted):
    assert open_request(text) == wanted


@pytest.mark.parametrize(
    "text",
    ["abrí chrome y buscá gatos", "abrí Chrome en YouTube", "¿qué es abrir un archivo?", "cerrá Chrome", "hola"],
)
def test_un_pedido_con_mas_cosas_va_al_modelo(text):
    assert open_request(text) is None


class FakeLauncher(AppLauncher):
    def __init__(self, folder: Path) -> None:
        super().__init__(dirs=[folder])
        self.launched: list[str] = []

    async def launch(self, app) -> bool:
        self.launched.append(app.id)
        return True


def _player(launcher, level="plan_then_act"):
    return ActionPlayer(RecordingHands(), policy=HablationxPolicy(level), apps=launcher, action_speed="fast")


def test_el_modelo_tiene_una_herramienta_para_abrir_apps():
    names = {tool["function"]["name"] for tool in TOOLS}
    assert "open" in names and "open" in ACTING_TOOLS
    assert "open(" in SYSTEM_PROMPT


def test_open_abre_la_app_sin_tocar_el_mouse_ni_el_teclado(tmp_path):
    launcher = FakeLauncher(_write_apps(tmp_path))
    player = _player(launcher)
    outcome = asyncio.run(player.perform("open", {"app": "chrome"}, frame=None, action_id="o1"))
    assert outcome["status"] == "done"
    assert "Chromium" in outcome["summary"]
    assert launcher.launched == ["chromium_chromium"]
    assert player.hands.calls == []


def test_open_con_un_nombre_ambiguo_dice_las_opciones(tmp_path):
    launcher = FakeLauncher(_write_apps(tmp_path))
    outcome = asyncio.run(_player(launcher).perform("open", {"app": "navegador"}, frame=None, action_id="o1"))
    assert outcome["status"] == "error"
    assert "Chromium" in outcome["summary"] and "Firefox" in outcome["summary"]
    assert launcher.launched == []


def test_open_de_algo_que_no_esta_lo_dice(tmp_path):
    launcher = FakeLauncher(_write_apps(tmp_path))
    outcome = asyncio.run(_player(launcher).perform("open", {"app": "gimp"}, frame=None, action_id="o1"))
    assert outcome["status"] == "error" and "gimp" in outcome["summary"]
    assert launcher.launched == []


def _session(model, launcher):
    return HablationxSession(
        config=SessionConfig(action_speed="fast", frame_settle_timeout_s=0.05, max_fps=100, level="plan_then_act"),
        model=model,
        source=FakeSource(),
        hands=RecordingHands(),
        overlay=NullOverlay(),
        ledger=EvidenceLedger(),
        apps=launcher,
    )


def test_abri_chrome_abre_directo_sin_llamar_al_modelo(tmp_path):
    async def scenario():
        launcher = FakeLauncher(_write_apps(tmp_path))
        model = ScriptedModel(turns=[])
        session = _session(model, launcher)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Abrí Chrome", source="voice")
        done = await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return launcher, model, done

    launcher, model, done = asyncio.run(scenario())
    assert launcher.launched == ["chromium_chromium"]
    assert model.seen == [], "el camino rápido no pasa por el modelo"
    assert "Chromium" in done["text"]


def test_si_el_nombre_es_ambiguo_decide_el_modelo(tmp_path):
    async def scenario():
        launcher = FakeLauncher(_write_apps(tmp_path))
        model = ScriptedModel(turns=[])
        session = _session(model, launcher)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("abrí el navegador")
        await asyncio.sleep(0.3)
        await session.close()
        return launcher, model

    launcher, model = asyncio.run(scenario())
    assert launcher.launched == []
    assert model.seen, "sin una app clara, el pedido sigue al modelo"


def test_abrir_no_espera_a_que_se_cierre_la_app(tmp_path, monkeypatch):
    # 18/12: la calculadora abría y el turno no terminaba. La app heredaba el caño de errores de gtk-launch y se
    # esperaba a que lo cerrara, o sea, a que la persona cerrara la app.
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "gio"
    fake.write_text("#!/bin/sh\nsleep 30 &\nexit 0\n", encoding="utf-8")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])

    async def scenario():
        started = time.monotonic()
        await launcher.launch(launcher.find("chromium")[0])
        return time.monotonic() - started

    assert asyncio.run(scenario()) < 3.0


def test_si_la_app_no_arranca_lo_dice(tmp_path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "gio"
    fake.write_text("#!/bin/sh\necho 'no existe esa app' >&2\nexit 1\n", encoding="utf-8")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])
    with pytest.raises(RuntimeError, match="no existe esa app"):
        asyncio.run(launcher.launch(launcher.find("chromium")[0]))


def _fake_gio(tmp_path, monkeypatch, body: str) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    fake = bin_dir / "gio"
    fake.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    return bin_dir


def test_abre_por_la_ruta_del_lanzador_y_no_por_un_nombre_que_se_vuelve_a_buscar(tmp_path, monkeypatch):
    # /optimus 18/12: el catálogo y gtk-launch buscaban cada uno por su lado (y un id con «-» era una opción).
    out = tmp_path / "args.txt"
    _fake_gio(tmp_path, monkeypatch, f'printf "%s\\n" "$@" > {out}')
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])
    app = launcher.find("chromium")[0]
    assert asyncio.run(launcher.launch(app)) is True
    assert out.read_text().split() == ["launch", str(app.path)]


def test_si_tarda_en_arrancar_no_dice_que_la_abrio(tmp_path, monkeypatch):
    # /optimus 18/12: pasado el tope se contestaba «Abrí X» sin saberlo.
    _fake_gio(tmp_path, monkeypatch, "sleep 5")
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])
    launcher.launch_timeout_s = 0.3
    player = ActionPlayer(RecordingHands(), policy=HablationxPolicy("plan_then_act"), apps=launcher)
    outcome = asyncio.run(player.perform("open", {"app": "chromium"}, frame=None, action_id="o1"))
    assert not outcome["summary"].startswith("Abrí")
    assert "arrancando" in outcome["summary"]


def test_con_confirmar_cada_paso_pregunta_antes_de_abrir_y_respeta_el_no(tmp_path):
    async def scenario():
        launcher = FakeLauncher(_write_apps(tmp_path))
        session = HablationxSession(
            config=SessionConfig(action_speed="fast", max_fps=100, level="confirm_each", confirm_timeout_s=5),
            model=ScriptedModel(turns=[]),
            source=FakeSource(),
            hands=RecordingHands(),
            overlay=NullOverlay(),
            ledger=EvidenceLedger(),
            apps=launcher,
        )
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Abrí Chrome")
        confirm = await wait_event(session, lambda e: e["kind"] == "confirm", timeout=3.0)
        assert "Abrir" in confirm["description"]
        await session.resolve_confirm(False, confirm["id"])
        await asyncio.sleep(0.2)
        await session.close()
        return launcher

    assert asyncio.run(scenario()).launched == []


class BrokenLauncher(FakeLauncher):
    async def launch(self, app) -> bool:
        raise RuntimeError("no arrancó")


def test_si_no_arranca_el_camino_rapido_avisa_el_error_y_no_dice_listo(tmp_path):
    async def scenario():
        session = _session(ScriptedModel(turns=[]), BrokenLauncher(_write_apps(tmp_path)))
        seen: list[dict] = []
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Abrí Chrome")
        error = await wait_event(session, lambda e: e["kind"] == "error", timeout=3.0)
        await asyncio.sleep(0.1)
        history, _queue = session.events.subscribe()
        seen.extend(history)
        await session.close()
        return error, seen

    error, seen = asyncio.run(scenario())
    assert "no arrancó" in error["text"]
    assert not [e for e in seen if e["kind"] == "done"]


def test_lo_oculto_no_cuenta_y_entre_dos_iguales_gana_la_primera_carpeta(tmp_path):
    first, second = tmp_path / "a", tmp_path / "b"
    first.mkdir()
    second.mkdir()
    (first / "editor.desktop").write_text("[Desktop Entry]\nType=Application\nName=Mío\nExec=mio\n", encoding="utf-8")
    (second / "editor.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Sistema\nExec=sis\n", encoding="utf-8"
    )
    (second / "x.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=X\nHidden=true\nExec=x\n", encoding="utf-8"
    )
    apps = load_apps([first, second])
    assert [(app.id, app.name) for app in apps] == [("editor", "Mío")]


def test_el_nombre_en_castellano_sale_de_las_traducciones_del_sistema(tmp_path, monkeypatch):
    import daimon_host.hablationx.apps as apps_module

    asked: list[str] = []

    class Spanish:
        def gettext(self, text: str) -> str:
            return {"Files": "Archivos"}.get(text, text)

    def translator(domain: str):
        asked.append(domain)
        return Spanish()

    monkeypatch.setattr(apps_module, "_translator", translator)
    folder = tmp_path / "applications"
    folder.mkdir()
    (folder / "nautilus.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Files\nX-GNOME-Gettext-Domain=nautilus\nExec=nautilus\n",
        encoding="utf-8",
    )
    (folder / "raro.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Raro\nX-GNOME-Gettext-Domain=../../etc/x\nExec=raro\n",
        encoding="utf-8",
    )
    apps = {app.id: app for app in load_apps([folder])}
    assert apps["nautilus"].name == "Archivos"
    assert asked == ["nautilus"], "un dominio con ../ no se usa para buscar traducciones"


def test_un_lanzador_ilegible_queda_en_el_log(tmp_path, caplog):
    folder = tmp_path / "applications"
    folder.mkdir()
    (folder / "roto.desktop").write_bytes(b"[Desktop Entry]\nName=\xff\xfe\nExec=x\n")
    with caplog.at_level("WARNING", logger="daimon-host.hablationx"):
        assert load_apps([folder]) == []
    assert "roto.desktop" in caplog.text


# «entrá a YouTube» abrió DL-YOUTUBE, un programa que tiene «youtube» entre sus palabras
# clave, y después se quedó dando vueltas. Un sitio se abre en el navegador, sin pasar por el modelo.
def _write_with_youtube_app(root: Path) -> Path:
    folder = _write_apps(root)
    (folder / "dl-youtube.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=DL-YOUTUBE\nKeywords=youtube;video;descargar;\nExec=dlyt\n",
        encoding="utf-8",
    )
    return folder


class SiteLauncher(FakeLauncher):
    def __init__(self, folder: Path) -> None:
        super().__init__(folder)
        self.opened: list[str] = []

    async def open_url(self, url: str) -> bool:
        self.opened.append(url)
        return True


@pytest.mark.parametrize(
    ("text", "wanted"),
    [
        ("Entrá a YouTube", "youtube"),
        ("entrá en youtube", "youtube"),
        ("Daimon, andá a Gmail", "gmail"),
        ("entrá al youtube por favor", "youtube"),
        ("abrí lanacion.com.ar", "lanacion.com.ar"),
    ],
)
def test_reconoce_un_pedido_de_entrar_a_un_sitio(text, wanted):
    assert open_request(text) == wanted


@pytest.mark.parametrize(
    ("name", "url"),
    [
        ("youtube", "https://www.youtube.com"),
        ("YouTube", "https://www.youtube.com"),
        ("gmail", "https://mail.google.com"),
        ("la pagina de github", "https://github.com"),
        ("lanacion.com.ar", "https://lanacion.com.ar"),
        ("www.example.com/ruta", "https://www.example.com/ruta"),
    ],
)
def test_un_sitio_conocido_o_una_direccion_tiene_su_url(name, url):
    assert site_url(name) == url


@pytest.mark.parametrize("name", ["chrome", "archivos", "visual studio code", "", "la calculadora"])
def test_una_app_no_es_un_sitio(name):
    assert site_url(name) is None


def test_open_de_un_sitio_va_al_navegador_y_no_a_un_programa_parecido(tmp_path):
    launcher = SiteLauncher(_write_with_youtube_app(tmp_path))
    outcome = asyncio.run(_player(launcher).perform("open", {"app": "YouTube"}, frame=None, action_id="o1"))
    assert outcome["status"] == "done"
    assert launcher.opened == ["https://www.youtube.com"]
    assert launcher.launched == [], "DL-YOUTUBE no es YouTube"


def test_una_app_instalada_con_ese_nombre_exacto_le_gana_al_sitio(tmp_path):
    folder = _write_apps(tmp_path)
    (folder / "spotify.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Spotify\nExec=spotify\n", encoding="utf-8"
    )
    launcher = SiteLauncher(folder)
    outcome = asyncio.run(_player(launcher).perform("open", {"app": "spotify"}, frame=None, action_id="o1"))
    assert outcome["status"] == "done"
    assert launcher.launched == ["spotify"] and launcher.opened == []


def test_entra_a_youtube_abre_el_sitio_sin_llamar_al_modelo(tmp_path):
    async def scenario():
        launcher = SiteLauncher(_write_with_youtube_app(tmp_path))
        model = ScriptedModel(turns=[])
        session = _session(model, launcher)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Entrá a YouTube", source="voice")
        done = await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return launcher, model, done

    launcher, model, done = asyncio.run(scenario())
    assert launcher.opened == ["https://www.youtube.com"]
    assert launcher.launched == []
    assert model.seen == [], "el camino rápido no pasa por el modelo"
    assert "youtube" in done["text"].lower()


# «entrá a YouTube y buscá música para programar» llevó 7 vueltas del modelo (abrió la búsqueda
# dos veces, apretó alt+Tab) y no terminó. Buscar en un sitio conocido es ir a su página de resultados.
@pytest.mark.parametrize(
    ("text", "url"),
    [
        (
            "entrá a YouTube y buscá música para programar",
            "https://www.youtube.com/results?search_query=musica+para+programar",
        ),
        ("buscá gatos en youtube", "https://www.youtube.com/results?search_query=gatos"),
        ("Daimon, buscame el clima de Madrid en Google", "https://www.google.com/search?q=el+clima+de+madrid"),
        ("poné lofi en YouTube", "https://www.youtube.com/results?search_query=lofi"),
        ("abrí wikipedia y buscá Borges", "https://es.wikipedia.org/w/index.php?search=borges"),
    ],
)
def test_buscar_en_un_sitio_conocido_va_a_sus_resultados(text, url):
    assert search_request(text) == url


@pytest.mark.parametrize(
    "text",
    ["buscá gatos", "entrá a YouTube", "buscá el archivo en la carpeta", "entrá a YouTube y poné el primer video", ""],
)
def test_lo_que_no_es_buscar_en_un_sitio_conocido_no_es_busqueda(text):
    assert search_request(text) is None


def test_buscar_en_youtube_va_directo_sin_llamar_al_modelo(tmp_path):
    async def scenario():
        launcher = SiteLauncher(_write_with_youtube_app(tmp_path))
        model = ScriptedModel(turns=[])
        session = _session(model, launcher)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Entrá a YouTube y buscá música para programar", source="voice")
        done = await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return launcher, model, done

    launcher, model, done = asyncio.run(scenario())
    assert launcher.opened == ["https://www.youtube.com/results?search_query=musica+para+programar"]
    assert model.seen == []
    assert "musica para programar" in done["text"].lower() and "youtube" in done["text"].lower()


def test_si_el_navegador_falla_no_dice_que_abrio_el_sitio(tmp_path, monkeypatch):
    # /optimus 19/12: con gio fallando contestaba «Pedí abrir…» como hecho, y la voz no se enteraba del error.
    _fake_gio(tmp_path, monkeypatch, "exit 4")
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])
    player = ActionPlayer(RecordingHands(), policy=HablationxPolicy("plan_then_act"), apps=launcher)
    outcome = asyncio.run(player.perform("open", {"app": "youtube"}, frame=None, action_id="o1"))
    assert outcome["status"] == "error"
    assert "youtube.com" in outcome["summary"]


class _BrowserLauncher(SiteLauncher):
    def __init__(self, folder: Path, answer: bool | None) -> None:
        super().__init__(folder)
        self.answer = answer

    async def open_url(self, url: str) -> bool | None:
        self.opened.append(url)
        return self.answer


def _search_events(tmp_path, answer: bool | None) -> list[dict]:
    async def scenario():
        session = _session(ScriptedModel(turns=[]), _BrowserLauncher(_write_with_youtube_app(tmp_path), answer))
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Buscá gatos en YouTube", source="voice")
        await wait_event(session, lambda e: e["kind"] in {"done", "error"}, timeout=3.0)
        await session.close()
        return list(session.events._history)

    return asyncio.run(scenario())


def test_si_el_navegador_falla_no_dice_que_busco(tmp_path):
    events = _search_events(tmp_path, False)
    said = [e.get("text", "") for e in events if e["kind"] in {"done", "say"}]
    assert not any("Busqué" in text for text in said), said
    assert any(e["kind"] == "error" for e in events)


def test_si_el_navegador_no_contesta_todavia_no_dice_que_ya_busco(tmp_path):
    events = _search_events(tmp_path, None)
    done = [e for e in events if e["kind"] == "done"]
    assert done and not done[-1]["text"].startswith("Busqué"), done
    assert "gatos" in done[-1]["text"]


def test_una_direccion_escrita_conserva_las_mayusculas_del_camino():
    # Un id de video distingue mayúsculas: en minúsculas el enlace no existe.
    assert site_url("YouTube.com/watch?v=dQw4w9WgXcQ") == "https://youtube.com/watch?v=dQw4w9WgXcQ"


def test_si_el_navegador_tarda_avisa_que_lo_pidio_sin_darlo_por_fallado(tmp_path, monkeypatch):
    _fake_gio(tmp_path, monkeypatch, "sleep 5")
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)])
    launcher.launch_timeout_s = 0.3
    player = ActionPlayer(RecordingHands(), policy=HablationxPolicy("plan_then_act"), apps=launcher)
    outcome = asyncio.run(player.perform("open", {"app": "youtube"}, frame=None, action_id="o1"))
    assert outcome["status"] == "done"
    assert outcome["summary"].startswith("Pedí abrir")


def test_si_el_navegador_falla_el_modelo_no_recuerda_que_busco(tmp_path):
    # /optimus 19/12 (OCR): el historial guardaba «Busqué…» y el turno siguiente partía de una búsqueda que no pasó.
    async def scenario():
        session = _session(ScriptedModel(turns=[]), _BrowserLauncher(_write_with_youtube_app(tmp_path), False))
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say("Buscá gatos en YouTube", source="voice")
        await wait_event(session, lambda e: e["kind"] == "error", timeout=3.0)
        await session.close()
        return [m.content for m in session._history if m.role == "assistant"]

    remembered = asyncio.run(scenario())
    assert remembered and not any("Busqué" in str(text) for text in remembered), remembered


# --- perfiles del navegador («en la sesión Trabajo de Chrome») -------------------------------------


def _local_state(tmp_path: Path) -> Path:
    state = tmp_path / "Local State"
    state.write_text(
        json.dumps(
            {
                "profile": {
                    "info_cache": {
                        "Default": {"name": "Trabajo"},
                        "Profile 1": {"name": "estudio"},
                        "Profile 3": {"name": "Tienda Del Centro"},
                    }
                }
            }
        ),
        encoding="utf-8",
    )
    return state


def test_lee_los_perfiles_del_navegador_por_su_nombre(tmp_path):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    profile = launcher.browser_profile("trabajo")
    assert profile is not None and profile.directory == "Default" and profile.command == ["chromium"]
    assert launcher.browser_profile("tienda del centro").directory == "Profile 3"
    assert launcher.browser_profile("casa") is None


@pytest.mark.parametrize(
    "text",
    [
        "le pedí que abriera youtube",  # no es un pedido de perfil
    ],
)
def test_sin_perfil_el_pedido_queda_igual(tmp_path, text):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    assert launcher.split_profile(text) == (normalize(text), None)


@pytest.mark.parametrize(
    "text",
    [
        "Abrí YouTube en la sesión Trabajo de Chrome y buscá música para programadores",
        "abri youtube en la sesion trabajo en chrome y busca musica para programadores",
        "Buscá música para programadores en YouTube con mi perfil Trabajo",
        "entrá a youtube en chrome con la cuenta trabajo y buscá música para programadores",
    ],
)
def test_entiende_el_perfil_del_navegador_y_lo_saca_del_pedido(tmp_path, text):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    rest, profile = launcher.split_profile(text)
    assert profile is not None and profile.directory == "Default"
    search = search_parts(rest)
    assert search is not None and search.site == "youtube"
    assert search.query == "musica para programadores"


def test_un_perfil_que_no_existe_no_se_inventa(tmp_path):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    rest, profile = launcher.split_profile("abrí youtube en la sesión casa de chrome y buscá gatos")
    assert profile is None
    # Sin ese perfil no se abre en otro callado: el pedido sigue entero al modelo.
    assert search_parts(rest) is None


def test_abre_la_direccion_con_el_perfil_pedido(tmp_path, monkeypatch):
    out = tmp_path / "args.txt"
    bin_dir = _fake_gio(tmp_path, monkeypatch, "exit 0")
    browser = bin_dir / "navegador"
    browser.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > {out}\n', encoding="utf-8")
    browser.chmod(0o755)
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), [str(browser)])])
    profile = launcher.browser_profile("trabajo")
    assert asyncio.run(launcher.open_url("https://www.youtube.com", profile=profile)) is True
    assert out.read_text().split() == ["--profile-directory=Default", "https://www.youtube.com"]


class _ProfileLauncher(SiteLauncher):
    def __init__(self, folder: Path, state: Path) -> None:
        super().__init__(folder)
        self._browsers = [(state, ["chromium"])]
        self.profiles: list[str | None] = []

    async def open_url(self, url: str, profile=None) -> bool | None:
        self.opened.append(url)
        self.profiles.append(profile.directory if profile else None)
        return True


def test_buscar_en_youtube_con_el_perfil_trabajo_va_directo_sin_el_modelo(tmp_path):
    async def scenario():
        launcher = _ProfileLauncher(_write_with_youtube_app(tmp_path), _local_state(tmp_path))
        model = ScriptedModel(turns=[])
        session = _session(model, launcher)
        session.start()
        await wait_event(session, lambda e: e["kind"] == "frame")
        await session.say(
            "Abrí YouTube en la sesión Trabajo de Chrome y buscá música para programadores", source="voice"
        )
        await wait_event(session, lambda e: e["kind"] == "done", timeout=3.0)
        await session.close()
        return launcher, model

    launcher, model = asyncio.run(scenario())
    assert launcher.opened == ["https://www.youtube.com/results?search_query=musica+para+programadores"]
    assert launcher.profiles == ["Default"]
    assert model.seen == []


def test_en_chrome_sin_perfil_va_por_el_navegador_de_siempre(tmp_path):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    rest, profile = launcher.split_profile("Entrá a YouTube en Chrome y buscá gatos")
    assert profile is None
    assert search_request(rest) == "https://www.youtube.com/results?search_query=gatos"


@pytest.mark.parametrize(
    "text",
    [
        # Whisper pone comas y puntos donde la persona hace una pausa (19/12: «no hizo nada»).
        "Abrí YouTube en la sesión Trabajo de Chrome, y buscá música para programadores.",
        "Abrí YouTube, en la sesión trabajo de Chrome y buscá música para programadores.",
        "Abrí YouTube en la sesión del trabajo de Chrome y buscá música para programadores...",
        "Abrí YouTube en la sesión Trabajo de Chrome, buscá música para programadores.",
    ],
)
def test_la_puntuacion_de_whisper_no_rompe_el_camino_rapido(tmp_path, text):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    rest, profile = launcher.split_profile(text)
    assert profile is not None and profile.directory == "Default"
    search = search_parts(rest)
    assert search is not None and search.query == "musica para programadores", rest


@pytest.mark.parametrize(
    ("text", "url"),
    [
        ("Buscá gatos en YouTube.", "https://www.youtube.com/results?search_query=gatos"),
        ("Entrá a YouTube, y buscá gatos...", "https://www.youtube.com/results?search_query=gatos"),
    ],
)
def test_la_puntuacion_de_whisper_no_rompe_una_busqueda(text, url):
    assert search_request(text) == url


# Lucas, 19/12 (21:00): el pedido con perfil no entró por el camino rápido y el modelo dio 14 vueltas con 7 clics
# porque `open` no sabía de perfiles ni de búsquedas. Con ambos, el modelo lo hace en una sola acción.
def test_el_open_del_modelo_conoce_el_perfil_y_la_busqueda():
    spec = next(tool["function"] for tool in TOOLS if tool["function"]["name"] == "open")
    assert {"profile", "search"} <= set(spec["parameters"]["properties"])
    assert spec["parameters"]["required"] == ["app"]
    assert "search" in SYSTEM_PROMPT and "profile" in SYSTEM_PROMPT


def test_open_del_modelo_busca_en_el_sitio_con_el_perfil(tmp_path):
    launcher = _ProfileLauncher(_write_with_youtube_app(tmp_path), _local_state(tmp_path))
    args = {"app": "YouTube", "search": "música para programadores", "profile": "Trabajo"}
    outcome = asyncio.run(_player(launcher).perform("open", args, frame=None, action_id="o1"))
    assert outcome["status"] == "done", outcome
    assert launcher.opened == ["https://www.youtube.com/results?search_query=m%C3%BAsica+para+programadores"]
    assert launcher.profiles == ["Default"]


def test_open_con_busqueda_en_un_sitio_sin_buscador_lo_dice(tmp_path):
    launcher = _ProfileLauncher(_write_with_youtube_app(tmp_path), _local_state(tmp_path))
    args = {"app": "gmail", "search": "facturas"}
    outcome = asyncio.run(_player(launcher).perform("open", args, frame=None, action_id="o1"))
    assert outcome["status"] == "error" and "buscar" in outcome["summary"]
    assert launcher.opened == []


def test_open_con_un_perfil_que_no_existe_dice_cuales_hay(tmp_path):
    launcher = _ProfileLauncher(_write_with_youtube_app(tmp_path), _local_state(tmp_path))
    args = {"app": "YouTube", "profile": "Casa"}
    outcome = asyncio.run(_player(launcher).perform("open", args, frame=None, action_id="o1"))
    assert outcome["status"] == "error"
    assert "Trabajo" in outcome["summary"] and "estudio" in outcome["summary"]
    assert launcher.opened == [], "no se abre en otro perfil callado"


@pytest.mark.parametrize(
    "text",
    [
        "Abrí YouTube en la sesión Trabajo de Chrome y buscá música para programadores, por favor.",
        "Abrí YouTube en la sesión Trabajo de Chrome y después buscá música para programadores.",
    ],
)
def test_el_camino_rapido_aguanta_por_favor_y_despues(tmp_path, text):
    launcher = AppLauncher(dirs=[_write_apps(tmp_path)], browsers=[(_local_state(tmp_path), ["chromium"])])
    rest, profile = launcher.split_profile(text)
    assert profile is not None and profile.directory == "Default"
    search = search_parts(rest)
    assert search is not None and search.query == "musica para programadores", rest


def test_abri_google_con_chrome_instalado_abre_chrome(tmp_path):
    """«Abrí Google» es el navegador de Google: con Chrome o Chromium instalado abre la app, no google.com."""
    launcher = FakeLauncher(_write_apps(tmp_path))
    outcome = asyncio.run(_player(launcher).perform("open", {"app": "Google"}, frame=None, action_id="o1"))
    assert outcome["status"] == "done"
    assert launcher.launched == ["chromium_chromium"]


def test_abri_google_sin_navegador_de_google_abre_la_pagina(tmp_path):
    launcher = FakeLauncher(tmp_path)
    assert launcher.site("Google") == "https://www.google.com"
