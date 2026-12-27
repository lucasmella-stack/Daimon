"""Armar un módulo a partir de lo que la persona pide, probarlo antes de guardarlo, y borrar (29/11/2026).

Lucas: «que la persona pueda escribir de qué quiere el módulo y que se compile solo… para que
tenga la guía de cómo se crean; si no, puede integrar algo que no funcione». Y: «deberían poder
borrarse los que no son indispensables o los que se crean y no se usan».
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import kernel_modules, module_draft
from daimon_host.kernel_modules import ModuleError, create_module, is_removable, remove_module, restore_removed
from daimon_host.module_draft import Draft, DraftError, parse_draft, passes, problems, try_out
from daimon_host.routes import kernel_routes

MANUAL = (
    "# Zorbalink — sincronizar carpetas\n\n"
    "## Datos clave (clave = valor)\n"
    "- zorbalink.instalar = zorbalink setup --user\n"
    "- zorbalink.puerto = 7421\n"
    "- zorbalink.config = ~/.config/zorbalink/zorba.toml\n"
    "- zorbalink.sincronizar = zorbalink push <carpeta>\n\n"
    "## Qué es\n"
    "Zorbalink copia una carpeta a otra máquina y la mantiene igual. Corre como un servicio del usuario "
    "y escucha en el puerto 7421. Su configuración vive en ~/.config/zorbalink/zorba.toml.\n\n"
    "## Uso\n"
    "Se instala con `zorbalink setup --user`. Para mandar una carpeta, `zorbalink push <carpeta>`; "
    "para traerla, `zorbalink pull <carpeta>`. El estado se ve con `zorbalink status`, que lista cada "
    "carpeta con la fecha de su última copia.\n"
)
BUENO = Draft(
    name="zorbalink",
    keywords=["zorbalink", "zorba.toml", "zorbalink push"],
    content=MANUAL,
    questions=[
        ("¿En qué puerto escucha zorbalink?", "7421"),
        ("¿Cómo instalo zorbalink?", "zorbalink setup --user"),
        ("¿Dónde está la configuración de zorbalink?", "~/.config/zorbalink/zorba.toml"),
        ("¿Cómo mando una carpeta con zorbalink?", "zorbalink push"),
    ],
)


def _con(**cambios) -> Draft:
    return Draft(**{**BUENO.__dict__, **cambios})


def _como_json(draft: Draft) -> str:
    return json.dumps(
        {
            "nombre": draft.name,
            "palabras_clave": draft.keywords,
            "manual": draft.content,
            "preguntas": [{"pregunta": q, "respuesta": a} for q, a in draft.questions],
        },
        ensure_ascii=False,
    )


# --- la forma: lo que se ve sin modelo ----------------------------------------------------------


def test_un_borrador_bien_armado_no_tiene_problemas():
    assert problems(BUENO) == []


@pytest.mark.parametrize(
    ("cambio", "dice"),
    [
        ({"name": "x"}, "El nombre tiene que tener"),
        ({"keywords": ["zorbalink", "zorba.toml"]}, "entre 3 y 12 palabras clave"),
        ({"keywords": ["zorbalink", "Zorbalink", "ZORBALINK"]}, "entre 3 y 12 palabras clave"),
        ({"content": MANUAL[:300]}, "muy corto"),
        ({"content": MANUAL + "x" * 6000}, "pasa de 6000 caracteres"),
        ({"content": MANUAL.replace("- zorbalink.", "zorbalink.")}, "Faltan los datos clave arriba"),
        ({"content": "x" * 950 + MANUAL}, "Faltan los datos clave arriba"),
        ({"content": MANUAL + "\nTODO: completar el resto.\n"}, "partes sin completar"),
        ({"questions": BUENO.questions[:3]}, "al menos 4 preguntas"),
    ],
)
def test_lo_que_no_cumple_la_guia_se_dice_con_su_motivo(cambio, dice):
    encontrados = problems(_con(**cambio))
    assert any(dice in problema for problema in encontrados), encontrados


def test_las_preguntas_que_no_prueban_nada_se_descartan_y_si_quedan_pocas_se_dice_por_que():
    floja = ("¿Qué versión de zorbalink hay?", "9.9.9")  # la respuesta no está en el manual
    sin_clave = ("¿En qué puerto escucha?", "7421")  # el chat no llegaría al módulo con esta
    # Con cuatro buenas, las dos flojas se van y el borrador sirve.
    limpio = module_draft.with_usable_questions(_con(questions=[*BUENO.questions, floja, sin_clave]))
    assert limpio.questions == BUENO.questions and problems(limpio) == []
    # Con tres buenas, la que falta la arma el host con un dato clave (ver la prueba de abajo); sin
    # datos clave de donde sacarla, no alcanza y se dice.
    assert (
        len(module_draft.with_usable_questions(_con(questions=[*BUENO.questions[:3], floja, sin_clave])).questions) == 4
    )
    sin_datos = MANUAL.replace("- zorbalink.", "zorbalink.")
    corto = module_draft.with_usable_questions(
        _con(content=sin_datos, questions=[*BUENO.questions[:3], floja, sin_clave])
    )
    assert len(corto.questions) == 3
    assert any("al menos 4 preguntas" in p for p in problems(corto))
    # Y sin limpiar, se dice qué tenía cada una.
    encontrados = problems(_con(questions=[floja, sin_clave]))
    assert any("no está escrita en el manual" in p for p in encontrados)
    assert any("no nombra ninguna palabra clave" in p for p in encontrados)


def test_si_faltan_preguntas_el_host_las_arma_con_los_datos_clave_del_manual():
    # El modelo chico escribe bien el manual y mal las preguntas (29/11): no hace falta pedírselas.
    armado = module_draft.with_usable_questions(_con(questions=BUENO.questions[:1]))
    assert len(armado.questions) == 4 and problems(armado) == []
    assert armado.questions[0] == BUENO.questions[0]
    # No repite el dato que ya se pregunta (el puerto) y usa los otros tres.
    assert armado.questions[1:] == [
        ("Según el módulo zorbalink, ¿cuál es el valor de «zorbalink.instalar»?", "zorbalink setup --user"),
        ("Según el módulo zorbalink, ¿cuál es el valor de «zorbalink.config»?", "~/.config/zorbalink/zorba.toml"),
        ("Según el módulo zorbalink, ¿cuál es el valor de «zorbalink.sincronizar»?", "zorbalink push <carpeta>"),
    ]
    # Con las que hacían falta no agrega ninguna.
    assert module_draft.with_usable_questions(BUENO).questions == BUENO.questions
    # Un valor larguísimo no sirve de respuesta esperada.
    largo = MANUAL.replace("- zorbalink.puerto = 7421", "- zorbalink.todo = " + "x" * 120)
    assert all(
        len(a) <= 80 for _q, a in module_draft.with_usable_questions(_con(content=largo, questions=[])).questions
    )


def test_un_nombre_que_ya_existe_es_un_problema():
    assert problems(BUENO, lambda module_id: module_id == "zorbalink") == ["Ya hay un módulo que se llama zorbalink."]


def test_la_respuesta_se_busca_en_el_manual_sin_mirar_tildes_ni_mayusculas():
    preguntas = [*BUENO.questions[:3], ("¿Qué es Zorbalink?", "MANTIENE IGUAL")]
    assert problems(_con(questions=preguntas)) == []


# --- leer lo que escribió el modelo -------------------------------------------------------------


def test_el_borrador_del_modelo_se_lee_y_el_nombre_queda_como_id():
    escrito = _como_json(_con(name="Zorba Link"))
    leido = parse_draft(f"Acá va:\n```json\n{escrito}\n```")
    assert leido.name == "zorba-link" and leido.content == MANUAL.strip() and len(leido.questions) == 4


@pytest.mark.parametrize(
    "crudo",
    [
        "no es json",
        "[1, 2]",
        '{"nombre": "x", "manual": "y"}',
        '{"nombre": "x", "palabras_clave": "a", "preguntas": []}',
    ],
)
def test_lo_que_no_es_un_borrador_falla_con_un_mensaje_para_la_persona(crudo):
    with pytest.raises(DraftError):
        parse_draft(crudo)


def test_al_modelo_se_le_da_la_guia_el_pedido_y_la_documentacion_recortada():
    mensajes = module_draft.writer_messages("  quiero un módulo de zorbalink  ", "DOC " * 20_000)
    assert mensajes[0]["role"] == "system" and "Datos clave (clave = valor)" in mensajes[0]["content"]
    assert "quiero un módulo de zorbalink" in mensajes[1]["content"]
    assert (
        "usá sólo esto" in mensajes[1]["content"] and len(mensajes[1]["content"]) < module_draft.MAX_SOURCE_CHARS + 400
    )
    assert "Documentación pegada" not in module_draft.writer_messages("zorbalink")[1]["content"]


# --- la prueba con el modelo --------------------------------------------------------------------


def test_cada_pregunta_se_hace_con_el_manual_adelante_y_pasa_si_trae_el_dato():
    vistos = []

    def modelo(manual: str, pregunta: str) -> str:
        vistos.append((manual, pregunta))
        return "Escucha en el puerto 7421." if "puerto" in pregunta else "No lo sé."

    resultado = try_out(BUENO, modelo)
    assert [r["ok"] for r in resultado] == [True, False, False, False]
    assert all(manual == MANUAL for manual, _ in vistos) and len(vistos) == 4
    assert resultado[0] == {
        "question": "¿En qué puerto escucha zorbalink?",
        "expected": "7421",
        "answer": "Escucha en el puerto 7421.",
        "ok": True,
    }


def test_si_el_modelo_no_contesta_esa_pregunta_no_pasa_y_las_demas_siguen():
    def modelo(_manual: str, pregunta: str) -> str:
        if "puerto" in pregunta:
            raise TimeoutError("tardó")
        return "zorbalink setup --user"

    resultado = try_out(BUENO, modelo)
    assert resultado[0]["ok"] is False and "no contestó" in resultado[0]["answer"]
    assert resultado[1]["ok"] is True


def test_se_guarda_solo_sin_problemas_y_con_cuatro_de_cada_cinco_bien():
    bien, mal = {"ok": True}, {"ok": False}
    assert passes([], [bien] * 4)
    assert passes([], [bien, bien, bien, bien, mal])
    assert not passes([], [bien, bien, bien, mal])
    assert not passes(["algo"], [bien] * 4)
    assert not passes([], [])


# --- las rutas ----------------------------------------------------------------------------------


@pytest.fixture
def panel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    raiz = tmp_path / "spores"
    (raiz / "public" / "uv").mkdir(parents=True)
    (raiz / "public" / "uv" / "spore.toml").write_text(
        '[manifest]\nname = "uv"\ndomain = "tooling/python/uv"\n[routing]\nkeywords = ["uv"]\n[execution]\nmode = "knowledge"\n[knowledge]\ncontent = "uv venv crea el entorno."\n',
        encoding="utf-8",
    )
    (raiz / "public" / "daimon").mkdir()
    (raiz / "public" / "daimon" / "spore.toml").write_text(
        '[manifest]\nname = "daimon"\ndomain = "daimon"\n[routing]\nkeywords = ["daimon"]\n[execution]\nmode = "knowledge"\n[knowledge]\ncontent = "Daimon corre local."\n',
        encoding="utf-8",
    )
    monkeypatch.setattr(kernel_routes, "_spores_root", lambda: raiz)
    monkeypatch.setattr(kernel_modules, "prefs_path", lambda: tmp_path / "kernel-modules.json")
    monkeypatch.setattr(kernel_routes, "_reload_host_rs", lambda module_id: (True, None))
    monkeypatch.setattr(kernel_routes, "_reload_host_rs_without", lambda module_id: (True, None))
    escrito = {"texto": _como_json(BUENO), "pedidos": []}

    def writer(mensajes):
        escrito["pedidos"].append(mensajes)
        return escrito["texto"], "modelo-de-prueba"

    app = FastAPI()
    app.include_router(
        kernel_routes.build_router(
            writer=writer,
            ask=lambda _manual, _q: "7421, zorbalink setup --user, ~/.config/zorbalink/zorba.toml, zorbalink push",
        )
    )
    return TestClient(app), raiz, escrito


def test_pedir_un_modulo_devuelve_el_borrador_probado_y_no_guarda_nada(panel):
    cliente, raiz, escrito = panel
    respuesta = cliente.post("/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink"})
    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo["passed"] is True and cuerpo["problems"] == [] and cuerpo["written_by"] == "modelo-de-prueba"
    assert cuerpo["draft"]["name"] == "zorbalink" and len(cuerpo["answers"]) == 4
    assert "quiero un módulo para zorbalink" in escrito["pedidos"][0][1]["content"]
    assert not (raiz / "private").exists()


def test_un_borrador_mal_armado_vuelve_con_sus_problemas_y_sin_gastar_el_modelo_de_prueba(panel):
    cliente, _raiz, escrito = panel
    escrito["texto"] = _como_json(_con(content=MANUAL[:300]))
    cuerpo = cliente.post("/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink"}).json()
    assert cuerpo["passed"] is False and cuerpo["answers"] == []
    assert any("muy corto" in problema for problema in cuerpo["problems"])


def test_si_el_modelo_no_redacta_o_redacta_otra_cosa_se_dice(panel):
    cliente, _raiz, escrito = panel
    escrito["texto"] = "perdón, no puedo"
    respuesta = cliente.post("/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink"})
    assert respuesta.status_code == 502 and "formato pedido" in respuesta.json()["detail"]
    assert cliente.post("/v1/kernel/modules/draft", json={"description": "corto"}).status_code == 422


def test_un_borrador_que_no_cumple_la_guia_vuelve_al_modelo_con_lo_que_le_falta(tmp_path, monkeypatch):
    raiz = tmp_path / "spores"
    raiz.mkdir()
    monkeypatch.setattr(kernel_routes, "_spores_root", lambda: raiz)
    entregas = [_como_json(_con(keywords=["zorbalink"])), "esto no es json", _como_json(BUENO)]
    pedidos = []

    def writer(mensajes):
        pedidos.append(mensajes)
        return entregas[len(pedidos) - 1], "modelo-de-prueba"

    app = FastAPI()
    app.include_router(
        kernel_routes.build_router(
            writer=writer,
            ask=lambda _m, _q: "7421 zorbalink setup --user ~/.config/zorbalink/zorba.toml zorbalink push",
        )
    )
    cuerpo = (
        TestClient(app).post("/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink"}).json()
    )
    assert cuerpo["passed"] is True and len(pedidos) == 3
    # La segunda vuelta lleva el borrador anterior y por qué no servía; la tercera, que no era JSON.
    assert pedidos[1][-2] == {"role": "assistant", "content": entregas[0]}
    assert "entre 3 y 12 palabras clave" in pedidos[1][-1]["content"]
    assert "formato pedido" in pedidos[2][-1]["content"]


def test_despues_de_dos_correcciones_se_entrega_lo_que_haya_con_sus_problemas(tmp_path, monkeypatch):
    raiz = tmp_path / "spores"
    raiz.mkdir()
    monkeypatch.setattr(kernel_routes, "_spores_root", lambda: raiz)
    pedidos = []

    def writer(mensajes):
        pedidos.append(mensajes)
        return _como_json(_con(keywords=["zorbalink"])), "modelo-de-prueba"

    app = FastAPI()
    app.include_router(kernel_routes.build_router(writer=writer, ask=lambda _m, _q: "x"))
    cuerpo = (
        TestClient(app).post("/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink"}).json()
    )
    assert len(pedidos) == 3  # el primero y dos correcciones: no sigue para siempre
    assert cuerpo["passed"] is False and any("palabras clave" in p for p in cuerpo["problems"])


def test_lo_que_la_persona_corrige_se_vuelve_a_probar(panel):
    cliente, _raiz, _ = panel
    corregido = {**BUENO.as_dict(), "name": "Zorba Link"}
    cuerpo = cliente.post("/v1/kernel/modules/check", json=corregido).json()
    assert cuerpo["passed"] is True and cuerpo["draft"]["name"] == "zorba-link"
    roto = {**BUENO.as_dict(), "keywords": ["zorbalink"]}
    assert cliente.post("/v1/kernel/modules/check", json=roto).json()["passed"] is False


def test_un_nombre_que_ya_tiene_otro_modulo_no_pasa(panel):
    cliente, _raiz, _ = panel
    cuerpo = cliente.post("/v1/kernel/modules/check", json={**BUENO.as_dict(), "name": "uv"}).json()
    assert cuerpo["passed"] is False and cuerpo["problems"] == ["Ya hay un módulo que se llama uv."]


# --- borrar -------------------------------------------------------------------------------------


def test_uno_creado_desde_el_panel_se_borra_del_disco(panel):
    cliente, raiz, _ = panel
    create_module(raiz, "zorbalink", ["zorbalink"], MANUAL, "otros")
    assert cliente.delete("/v1/kernel/modules/zorbalink").json() == {
        "id": "zorbalink",
        "removed": "deleted",
        "reloaded": True,
    }
    assert not (raiz / "private" / "zorbalink").exists()
    assert cliente.delete("/v1/kernel/modules/zorbalink").status_code == 404
    # El nombre queda libre.
    create_module(raiz, "zorbalink", ["zorbalink"], MANUAL, "otros")


def test_con_las_preferencias_rotas_no_se_borra_nada_del_disco(panel, tmp_path):
    # /optimus 29/11: la carpeta se borraba ANTES de leer las preferencias; con el archivo roto la
    # ruta contestaba que no se pudo y el módulo ya no estaba (y host-rs lo seguía teniendo cargado).
    cliente, raiz, _ = panel
    create_module(raiz, "zorbalink", ["zorbalink"], MANUAL, "otros")
    (tmp_path / "kernel-modules.json").write_text("{ esto no es json", encoding="utf-8")
    respuesta = cliente.delete("/v1/kernel/modules/zorbalink")
    assert respuesta.status_code == 409 and "Arreglalo" in respuesta.json()["detail"]
    assert (raiz / "private" / "zorbalink" / "spore.toml").is_file()
    # Arreglado el archivo, se borra.
    (tmp_path / "kernel-modules.json").unlink()
    assert cliente.delete("/v1/kernel/modules/zorbalink").json()["removed"] == "deleted"


def test_una_pregunta_que_no_prueba_nada_se_dice_aunque_haya_cuatro_o_mas():
    # /optimus 29/11: sólo se revisaban cuando faltaban preguntas.
    floja = ("¿Qué versión de zorbalink hay?", "9.9.9")
    encontrados = problems(_con(questions=[*BUENO.questions, floja]))
    assert len(BUENO.questions) >= 4
    assert any("no está escrita en el manual" in p for p in encontrados), encontrados


def test_un_archivo_de_preferencias_roto_se_avisa_al_leer_los_borrados(tmp_path, caplog):
    roto = tmp_path / "kernel-modules.json"
    assert kernel_modules.removed_modules(roto) == frozenset() and not caplog.records  # sin archivo: nada que avisar
    roto.write_text("{ esto no es json", encoding="utf-8")
    with caplog.at_level("WARNING"):
        assert kernel_modules.removed_modules(roto) == frozenset()
    assert any("borrados" in registro.getMessage() for registro in caplog.records)


def test_uno_de_fabrica_queda_en_el_repo_pero_deja_de_listarse_y_de_usarse(panel):
    cliente, raiz, _ = panel
    assert cliente.delete("/v1/kernel/modules/uv").json()["removed"] == "hidden"
    assert (raiz / "public" / "uv" / "spore.toml").is_file()
    assert "uv" in kernel_modules.disabled_modules() and "uv" in kernel_modules.removed_modules()
    estado = cliente.get("/v1/kernel/state").json()
    assert "uv" not in [m["id"] for m in estado["modules"]] and estado["removedCount"] == 1
    # Se recuperan todos juntos, y vuelven encendidos.
    assert cliente.post("/v1/kernel/modules/restore").json() == {"restored": 1}
    estado = cliente.get("/v1/kernel/state").json()
    assert next(m for m in estado["modules"] if m["id"] == "uv")["enabled"] is True and estado["removedCount"] == 0


def test_los_indispensables_no_se_borran(panel):
    cliente, raiz, _ = panel
    respuesta = cliente.delete("/v1/kernel/modules/daimon")
    assert respuesta.status_code == 409 and "indispensable" in respuesta.json()["detail"]
    assert not is_removable("toolcalling_browser") and is_removable("uv")
    with pytest.raises(ModuleError, match="indispensable"):
        remove_module(raiz, "toolcalling_browser")
    estado = cliente.get("/v1/kernel/state").json()
    borrables = {m["id"]: m.get("removable") for m in estado["modules"]}
    assert borrables["daimon"] is False and borrables["uv"] is True


def test_apagar_uno_no_pierde_los_borrados_ni_al_reves(panel):
    cliente, raiz, _ = panel
    create_module(raiz, "zorbalink", ["zorbalink"], MANUAL, "otros")
    cliente.delete("/v1/kernel/modules/uv")
    cliente.put("/v1/kernel/modules/zorbalink", json={"enabled": False})
    assert kernel_modules.removed_modules() == {"uv"}
    assert kernel_modules.disabled_modules() == {"uv", "zorbalink"}
    cliente.put("/v1/kernel/modules/zorbalink", json={"enabled": True})
    assert kernel_modules.disabled_modules() == {"uv"}
    assert restore_removed() == 1 and kernel_modules.disabled_modules() == frozenset()


def _con_nube(tmp_path, monkeypatch, nube):
    raiz = tmp_path / "spores"
    raiz.mkdir()
    monkeypatch.setattr(kernel_routes, "_spores_root", lambda: raiz)
    quien = []

    def local(_mensajes):
        quien.append("local")
        return _como_json(BUENO), "modelo-local"

    def de_nube(_mensajes):
        quien.append("nube")
        return _como_json(BUENO), "modelo-de-nube"

    app = FastAPI()
    app.include_router(
        kernel_routes.build_router(
            writer=local,
            ask=lambda _m, _q: "7421 zorbalink setup --user ~/.config/zorbalink/zorba.toml zorbalink push",
            cloud_writer=lambda: ("modelo-de-nube", de_nube) if nube else None,
        )
    )
    return TestClient(app), quien


def test_el_modulo_lo_redacta_esta_maquina_salvo_que_se_elija_la_nube(tmp_path, monkeypatch):
    # Lucas, 29/11: quién redacta se elige en el formulario. Sin elegir, nada sale de la máquina.
    cliente, quien = _con_nube(tmp_path, monkeypatch, nube=True)
    pedido = {"description": "quiero un módulo para zorbalink"}
    assert cliente.post("/v1/kernel/modules/draft", json=pedido).json()["written_by"] == "modelo-local"
    assert (
        cliente.post("/v1/kernel/modules/draft", json={**pedido, "writer": "local"}).json()["written_by"]
        == "modelo-local"
    )
    assert quien == ["local", "local"]
    assert (
        cliente.post("/v1/kernel/modules/draft", json={**pedido, "writer": "cloud"}).json()["written_by"]
        == "modelo-de-nube"
    )
    assert quien == ["local", "local", "nube"]
    assert cliente.post("/v1/kernel/modules/draft", json={**pedido, "writer": "otro"}).status_code == 422


def test_pedir_la_nube_sin_nube_configurada_no_cae_al_modelo_local_en_silencio(tmp_path, monkeypatch):
    cliente, quien = _con_nube(tmp_path, monkeypatch, nube=False)
    respuesta = cliente.post(
        "/v1/kernel/modules/draft", json={"description": "quiero un módulo para zorbalink", "writer": "cloud"}
    )
    assert respuesta.status_code == 409 and "nube" in respuesta.json()["detail"]
    assert quien == []
