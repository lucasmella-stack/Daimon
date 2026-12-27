"""Quién cuida la PC: el aviso del traje y el modelo que lo redacta (15/12/2026).

El aviso sale del estado del traje (lo que hizo el vigía, lo lento, la nube). El modelo elegido sólo
lo redacta: la acción que se ofrece la decide el traje, y si el modelo falla queda el texto fijo.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_host.traje_cuidador import Cuidador, aviso_fijo

PERFIL_SANO = {
    "papeles": {
        "charla": {"model_id": "daimon-charla", "lento": False, "apagado": False, "medicion": {"escribe_tps": 67.5}},
        "codigo": {"model_id": "mellum2.1", "lento": False, "apagado": False, "medicion": {"escribe_tps": 23.2}},
    }
}


def _estado(**extra: object) -> dict:
    return {"calibrado": True, "perfil": PERFIL_SANO, "acciones": [], "propuestas": [], "nube": None, **extra}


def test_sin_novedades_no_hay_aviso() -> None:
    assert aviso_fijo(_estado(), desde=0) is None


def test_accion_nueva_del_vigia_se_avisa_sin_ofrecer_nada() -> None:
    estado = _estado(acciones=[{"t": 50, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    aviso = aviso_fijo(estado, desde=10)
    assert aviso is not None
    assert aviso["id"] == "accion:50"
    assert aviso["texto"] == "Reinicié el código: se había quedado sin memoria."
    assert aviso["accion"] is None
    # Lo ya visto no se vuelve a avisar.
    assert aviso_fijo(estado, desde=50) is None


def test_accion_del_vigia_que_fallo_ofrece_reiniciar() -> None:
    estado = _estado(
        acciones=[{"t": 50, "papel": "charla", "accion": "reiniciar", "senal": "caído", "error": "no levantó"}]
    )
    aviso = aviso_fijo(estado, desde=0)
    assert aviso is not None
    assert aviso["accion"] == {"accion": "reiniciar", "papel": "charla"}


def test_papel_lento_ofrece_recalibrar() -> None:
    perfil = {"papeles": {**PERFIL_SANO["papeles"], "codigo": {**PERFIL_SANO["papeles"]["codigo"], "lento": True}}}
    aviso = aviso_fijo(_estado(perfil=perfil), desde=0)
    assert aviso is not None
    assert aviso["id"] == "lento:codigo"
    assert aviso["accion"] == {"accion": "recalibrar", "papel": "codigo"}


def test_la_nube_recomendada_se_avisa_y_no_ofrece_tocar_motores() -> None:
    motivo = "En esta máquina conviene la nube: el código no entra en esta máquina."
    aviso = aviso_fijo(_estado(nube={"recomienda": True, "motivo": motivo}), desde=0)
    assert aviso is not None
    assert aviso["texto"] == motivo
    assert aviso["accion"] is None


def test_quien_usa_solo_la_nube_no_recibe_avisos_de_lento_ni_de_nube() -> None:
    perfil = {"papeles": {**PERFIL_SANO["papeles"], "codigo": {**PERFIL_SANO["papeles"]["codigo"], "lento": True}}}
    estado = _estado(perfil=perfil, solo_nube=True, nube={"recomienda": True, "motivo": "x"})
    assert aviso_fijo(estado, desde=0) is None


def test_cuidador_guarda_el_modelo_y_por_defecto_es_local(tmp_path: Path) -> None:
    # 16/12: «Nadie» apaga las reparaciones del vigía; sin elegir no se apagan, así que el defecto es local.
    cuidador = Cuidador(config=lambda: tmp_path, completar=None)
    assert cuidador.modelo() == "local"
    cuidador.elegir("nube")
    assert Cuidador(config=lambda: tmp_path, completar=None).modelo() == "nube"
    with pytest.raises(ValueError):
        cuidador.elegir("cualquiera")


def test_con_un_modelo_elegido_el_texto_lo_redacta_el_y_una_sola_vez(tmp_path: Path) -> None:
    pedidos: list[tuple[str, list]] = []

    def completar(modelo: str, mensajes: list) -> str:
        pedidos.append((modelo, mensajes))
        return "  Se te había caído el código por memoria: ya lo levanté.  "

    cuidador = Cuidador(config=lambda: tmp_path, completar=completar)
    cuidador.elegir("local")
    estado = _estado(acciones=[{"t": 50, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    aviso = cuidador.aviso(estado, desde=0)
    assert aviso is not None
    assert aviso["texto"] == "Se te había caído el código por memoria: ya lo levanté."
    assert pedidos[0][0] == "local"
    # El mismo aviso no le vuelve a pedir al modelo.
    cuidador.aviso(estado, desde=0)
    assert len(pedidos) == 1


def test_si_el_modelo_falla_queda_el_texto_fijo(tmp_path: Path) -> None:
    def completar(modelo: str, mensajes: list) -> str:
        raise RuntimeError("backend caído")

    cuidador = Cuidador(config=lambda: tmp_path, completar=completar)
    cuidador.elegir("nube")
    estado = _estado(acciones=[{"t": 50, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    aviso = cuidador.aviso(estado, desde=0)
    assert aviso is not None
    assert "Reinicié el código" in aviso["texto"]


def test_con_ninguno_no_se_llama_a_ningun_modelo(tmp_path: Path) -> None:
    def completar(modelo: str, mensajes: list) -> str:
        raise AssertionError("no debía llamarse")

    cuidador = Cuidador(config=lambda: tmp_path, completar=completar)
    estado = _estado(acciones=[{"t": 50, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    assert cuidador.aviso(estado, desde=0) is not None


@pytest.mark.parametrize(
    ("senal", "por_que"),
    [
        ("oom en llm.log", "se había quedado sin memoria"),
        ("motor caído", "se había caído"),
        ("tps promedio 3.0 contra 31.2 calibrado", "andaba más lento que lo calibrado"),
        ("memoria disponible 900 MB, psi 40.0", "la máquina se estaba quedando sin memoria"),
        ("a pedido", "me lo pediste"),
    ],
)
def test_el_texto_fijo_traduce_la_senal_del_vigia(senal: str, por_que: str) -> None:
    estado = _estado(acciones=[{"t": 5, "papel": "charla", "accion": "recalibrar", "senal": senal, "error": None}])
    aviso = aviso_fijo(estado, desde=0)
    assert aviso is not None
    assert aviso["texto"] == f"Recalibré la charla: {por_que}."


@pytest.mark.parametrize(
    "redactado",
    ["", "Aviso original: «En esta máquina", "x" * 400, "«Reinicié el código»"],
)
def test_una_redaccion_rota_del_modelo_deja_el_texto_fijo(tmp_path: Path, redactado: str) -> None:
    cuidador = Cuidador(config=lambda: tmp_path, completar=lambda modelo, mensajes: redactado)
    cuidador.elegir("local")
    estado = _estado(acciones=[{"t": 50, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    aviso = cuidador.aviso(estado, desde=0)
    assert aviso is not None
    assert aviso["texto"] == "Reinicié el código: se había quedado sin memoria."


def test_dos_avisos_distintos_con_el_mismo_id_no_comparten_redaccion(tmp_path: Path) -> None:
    cuidador = Cuidador(config=lambda: tmp_path, completar=lambda modelo, mensajes: mensajes[-1]["content"][-30:])
    cuidador.elegir("local")
    uno = _estado(acciones=[{"t": 9, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}])
    otro = _estado(acciones=[{"t": 9, "papel": "charla", "accion": "reiniciar", "senal": "motor caído", "error": None}])
    assert cuidador.aviso(uno, desde=0)["texto"] != cuidador.aviso(otro, desde=0)["texto"]
