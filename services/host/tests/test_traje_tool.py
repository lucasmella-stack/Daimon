"""La herramienta `traje` del agente: Daimon mira y arregla sus propios motores (15/12/2026).

Nada toca el traje real: el `Traje` es un falso que anota lo que le piden.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.agents.workspace_tools import WorkspaceTools
from daimon_host.routes.traje_routes import TrajeError
from daimon_host.traje_tool import resumen, traje_call

ESTADO = {
    "calibrado": True,
    "perfil": {
        "papeles": {
            "charla": {
                "model_id": "daimon-charla",
                "lento": False,
                "apagado": False,
                "medicion": {"escribe_tps": 67.5},
            },
            "codigo": {"model_id": "mellum2.1", "lento": True, "apagado": False, "medicion": {"escribe_tps": 6.1}},
            "imagenes": {"model_id": "daimon-vista", "lento": False, "apagado": True, "medicion": None},
        }
    },
    "nube": {"recomienda": True, "motivo": "En esta máquina conviene la nube: el código va más lento que el piso."},
    "acciones": [{"t": 1, "papel": "codigo", "accion": "reiniciar", "senal": "oom", "error": None}],
    "propuestas": [],
    "aviso": None,
}


class TrajeFalso:
    def __init__(self, *, falla: str | None = None) -> None:
        self.pedidos: list[tuple[str, str]] = []
        self.falla = falla

    def estado(self) -> dict[str, Any]:
        return ESTADO

    def actuar(self, accion: str, papel: str) -> dict[str, Any]:
        self.pedidos.append((accion, papel))
        if self.falla:
            raise TrajeError(self.falla)
        return ESTADO


def test_resumen_dice_cada_papel_la_nube_y_lo_ultimo_del_vigia() -> None:
    texto = resumen(ESTADO)
    assert "charla: daimon-charla, 67.5 tok/s" in texto
    assert "codigo: mellum2.1, 6.1 tok/s (lento)" in texto
    assert "imagenes: apagado" in texto
    assert "conviene la nube" in texto
    assert "reiniciar codigo (oom)" in texto


def test_traje_call_estado_no_toca_nada() -> None:
    traje = TrajeFalso()
    assert "conviene la nube" in traje_call(traje)({"accion": "estado"})
    assert traje.pedidos == []


def test_traje_call_reinicia_y_cuenta_el_estado_nuevo() -> None:
    traje = TrajeFalso()
    texto = traje_call(traje)({"accion": "reiniciar", "papel": "codigo"})
    assert traje.pedidos == [("reiniciar", "codigo")]
    assert texto.startswith("Listo: reiniciar codigo.")


def test_traje_call_rechaza_papel_o_accion_desconocidos_sin_actuar() -> None:
    traje = TrajeFalso()
    assert traje_call(traje)({"accion": "apagar", "papel": "codigo"}).startswith("error:")
    assert traje_call(traje)({"accion": "reiniciar", "papel": "todo"}).startswith("error:")
    assert traje.pedidos == []


def test_traje_call_que_falla_devuelve_el_motivo() -> None:
    texto = traje_call(TrajeFalso(falla="otra calibración en curso"))({"accion": "recalibrar", "papel": "charla"})
    assert texto == "error: otra calibración en curso"


def _tools(tmp_path: Path, *, allow_writes: bool, gate: list | None = None, traje: Any = None) -> WorkspaceTools:
    async def step_gate(name: str, args: dict[str, Any]) -> str | None:
        assert gate is not None
        gate.append((name, args))
        return "la persona dijo que no"

    return WorkspaceTools(
        root=tmp_path,
        allow_writes=allow_writes,
        step_gate=step_gate if gate is not None else None,
        traje=traje,
    )


def test_el_agente_ve_traje_solo_si_el_host_la_cableo(tmp_path: Path) -> None:
    assert "traje" not in _tools(tmp_path, allow_writes=True).names()
    con = _tools(tmp_path, allow_writes=False, traje=traje_call(TrajeFalso()))
    assert "traje" in con.names()
    assert "traje" in con.line()
    assert [s["function"]["name"] for s in openai_tool_schemas(con.names())][-1] == "traje"


def test_quien_solo_lee_mira_el_estado_pero_no_reinicia(tmp_path: Path) -> None:
    traje = TrajeFalso()
    tools = _tools(tmp_path, allow_writes=False, traje=traje_call(traje))
    assert "conviene la nube" in asyncio.run(tools.call("traje", {"accion": "estado"}))
    assert asyncio.run(tools.call("traje", {"accion": "reiniciar", "papel": "codigo"})).startswith("error:")
    assert traje.pedidos == []


def test_en_manual_reiniciar_pide_permiso_y_mirar_no(tmp_path: Path) -> None:
    traje = TrajeFalso()
    gate: list = []
    tools = _tools(tmp_path, allow_writes=True, gate=gate, traje=traje_call(traje))
    asyncio.run(tools.call("traje", {"accion": "estado"}))
    assert gate == []
    texto = asyncio.run(tools.call("traje", {"accion": "reiniciar", "papel": "codigo"}))
    assert texto == "error: la persona dijo que no"
    assert [g[0] for g in gate] == ["traje"]
    assert traje.pedidos == []


def test_resumen_dice_si_la_persona_usa_solo_la_nube() -> None:
    assert "usa sólo la nube" in resumen({**ESTADO, "solo_nube": True})
    assert "usa sólo la nube" not in resumen(ESTADO)
