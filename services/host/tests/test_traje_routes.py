"""Tests de las rutas del traje (`GET /v1/traje`, `POST /v1/traje/adoptar`).

Ninguno toca el host de verdad ni el `daimon-traje` real: la carpeta de config es un `tmp_path` y
el binario es un script de sh que imprime lo que le toque. Así se prueba el contrato con el
binario sin calibrar nada.
"""

from __future__ import annotations

import json
import stat
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.routes.traje_routes import build_traje_router

MARCA = "# Escrito por el traje"


def _app(config: Path, binario: Path, *, timeout: float = 5.0) -> TestClient:
    app = FastAPI()
    app.include_router(build_traje_router(config=lambda: config, binario=binario, timeout=timeout))
    return TestClient(app)


def _binario_falso(tmp_path: Path, estado: dict | None, *, duerme: float = 0.0) -> Path:
    """Un `daimon-traje` de mentira: `estado` imprime ese JSON; `adoptar` dice listo."""
    estado_file = tmp_path / "estado-falso.json"
    estado_file.write_text(json.dumps(estado or {}), encoding="utf-8")
    registro = tmp_path / "invocaciones.txt"
    binario = tmp_path / "daimon-traje-falso"
    binario.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> "{registro}"\n'
        f'if [ "$1" = "adoptar" ]; then echo "Listo"; exit 0; fi\n'
        f"sleep {duerme}\n"
        f'cat "{estado_file}"\n',
        encoding="utf-8",
    )
    binario.chmod(binario.stat().st_mode | stat.S_IXUSR)
    return binario


def _accion(t: int, papel: str = "charla", accion: str = "recalibrar") -> dict:
    return {
        "t": t,
        "papel": papel,
        "senal": "tps promedio 3.0 contra 31.2 calibrado",
        "accion": accion,
        "antes": None,
        "despues": None,
        "error": None,
        "avisos": None,
    }


def _escribir_log(config: Path, lineas: list[str]) -> None:
    config.mkdir(parents=True, exist_ok=True)
    (config / "traje.log").write_text("\n".join(lineas) + "\n", encoding="utf-8")


def test_sin_perfil_calibrado_false(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    binario = _binario_falso(tmp_path, {"calibrado": False, "perfil": None, "sin_marca": [], "aviso": None})

    cuerpo = _app(config, binario).get("/v1/traje").json()

    assert cuerpo["calibrado"] is False
    assert cuerpo["perfil"] is None
    assert cuerpo["acciones"] == []
    assert cuerpo["propuestas"] == []


def test_lee_ultimas_20_acciones(tmp_path):
    config = tmp_path / "config"
    lineas = [json.dumps(_accion(t)) for t in range(1, 26)]
    # Una propuesta y una línea rota en medio: no cuentan como acción y no rompen la lectura.
    lineas.insert(3, json.dumps({"t": 99, "propuesta": "bajar", "papel": "charla", "model_id": "x", "gb": 1.0}))
    lineas.insert(5, "esto no es json")
    _escribir_log(config, lineas)
    binario = _binario_falso(tmp_path, {"calibrado": True, "perfil": {"papeles": {}}, "sin_marca": []})

    cuerpo = _app(config, binario).get("/v1/traje").json()

    assert len(cuerpo["acciones"]) == 20
    assert [a["t"] for a in cuerpo["acciones"]] == list(range(6, 26))


def test_propuestas_se_deduplican_por_modelo(tmp_path):
    config = tmp_path / "config"
    _escribir_log(
        config,
        [
            json.dumps({"t": 1, "propuesta": "bajar", "papel": "charla", "model_id": "gemma", "gb": 3.1}),
            json.dumps({"t": 2, "propuesta": "bajar", "papel": "codigo", "model_id": "gemma", "gb": 3.1}),
            json.dumps({"t": 3, "propuesta": "bajar", "papel": "capturas", "model_id": "ocr", "gb": 0.9}),
        ],
    )
    binario = _binario_falso(tmp_path, {"calibrado": True, "perfil": {"papeles": {}}, "sin_marca": []})

    propuestas = _app(config, binario).get("/v1/traje").json()["propuestas"]

    assert [p["model_id"] for p in propuestas] == ["gemma", "ocr"]
    assert propuestas[0]["gb"] == 3.1


def test_sin_binario_arma_la_respuesta_del_perfil_y_avisa(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    (config / "perfil-maquina.json").write_text(
        json.dumps({"papeles": {"charla": {"model_id": "daimon-charla"}}}), encoding="utf-8"
    )

    cuerpo = _app(config, tmp_path / "no-existe").get("/v1/traje").json()

    assert cuerpo["calibrado"] is True
    assert cuerpo["perfil"]["papeles"]["charla"]["model_id"] == "daimon-charla"
    assert cuerpo["aviso"] == "traje sin compilar"


def test_sin_marca_se_mira_en_los_archivos_sin_binario(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    (config / "nucleo.env").write_text("DAIMON_CHARLA_GPU_LAYERS=20\n", encoding="utf-8")
    (config / "local-model.codigo.env").write_text(f"{MARCA}\nX=1\n", encoding="utf-8")

    cuerpo = _app(config, tmp_path / "no-existe").get("/v1/traje").json()

    assert cuerpo["sin_marca"] == ["nucleo.env"]


def test_binario_que_no_contesta_no_cuelga_la_ruta(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    binario = _binario_falso(tmp_path, {"calibrado": True}, duerme=3)

    respuesta = _app(config, binario, timeout=0.5).get("/v1/traje")

    assert respuesta.status_code == 200
    assert respuesta.json()["aviso"] == "traje no contestó"


def test_adoptar_corre_el_binario_y_devuelve_el_estado(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    estado = {"calibrado": True, "perfil": {"papeles": {}}, "sin_marca": []}
    binario = _binario_falso(tmp_path, estado)

    cuerpo = _app(config, binario).post("/v1/traje/adoptar").json()

    invocaciones = (tmp_path / "invocaciones.txt").read_text(encoding="utf-8")
    assert "adoptar --config" in invocaciones
    assert cuerpo["calibrado"] is True
    assert cuerpo["sin_marca"] == []


def test_adoptar_sin_binario_es_409(tmp_path):
    config = tmp_path / "config"
    config.mkdir()

    respuesta = _app(config, tmp_path / "no-existe").post("/v1/traje/adoptar")

    assert respuesta.status_code == 409


def test_perfil_que_no_tiene_papeles_da_none(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    binario = _binario_falso(tmp_path, {"calibrado": True, "perfil": {"papeles": []}, "sin_marca": []})

    cuerpo = _app(config, binario).get("/v1/traje").json()

    assert cuerpo["perfil"] is None


def test_perfil_viejo_o_roto_sin_binario_da_none(tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    (config / "perfil-maquina.json").write_text("[1, 2]", encoding="utf-8")

    cuerpo = _app(config, tmp_path / "no-existe").get("/v1/traje").json()

    assert cuerpo["perfil"] is None
    assert cuerpo["calibrado"] is False


def test_archivo_ilegible_se_trata_como_ausente(tmp_path, monkeypatch):
    config = tmp_path / "config"
    config.mkdir()
    (config / "traje.log").write_text(json.dumps(_accion(1)) + "\n", encoding="utf-8")
    (config / "perfil-maquina.json").write_text("{}", encoding="utf-8")
    original = Path.read_text

    def ilegible(self, *args, **kwargs):
        if self.name in {"traje.log", "perfil-maquina.json"}:
            raise PermissionError("sin permiso")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", ilegible)
    binario = _binario_falso(tmp_path, {"calibrado": False, "perfil": None, "sin_marca": []})

    respuesta = _app(config, binario).get("/v1/traje")

    assert respuesta.status_code == 200
    assert respuesta.json()["acciones"] == []


def test_binario_por_defecto_cae_a_debug(tmp_path, monkeypatch):
    from daimon_host.routes import traje_routes

    monkeypatch.setattr(traje_routes, "DAIMON_ROOT", tmp_path)
    debug = tmp_path / "services" / "host-rs" / "target" / "debug"
    debug.mkdir(parents=True)
    (debug / "daimon-traje").write_text("#!/bin/sh\n", encoding="utf-8")

    assert traje_routes.binario_por_defecto() == debug / "daimon-traje"


def _binario_que_actua(tmp_path: Path, *, falla: bool = False) -> Path:
    """`actuar` anota sus argumentos y sale bien (o falla con un motivo); `estado` da un perfil."""
    registro = tmp_path / "invocaciones.txt"
    binario = tmp_path / "daimon-traje-actua"
    salida_actuar = 'echo "otra calibración en curso" >&2; exit 1' if falla else 'echo "Listo"; exit 0'
    binario.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> "{registro}"\n'
        f'if [ "$1" = "actuar" ]; then {salida_actuar}; fi\n'
        """echo '{"calibrado": true, "perfil": {"papeles": {}}, "nube": {"recomienda": false, "motivo": null}}'\n""",
        encoding="utf-8",
    )
    binario.chmod(binario.stat().st_mode | stat.S_IXUSR)
    return binario


def test_actuar_corre_el_binario_y_devuelve_el_estado(tmp_path: Path) -> None:
    config = tmp_path / "config"
    config.mkdir()
    binario = _binario_que_actua(tmp_path)
    respuesta = _app(config, binario).post("/v1/traje/actuar", json={"accion": "reiniciar", "papel": "codigo"})
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["nube"] == {"recomienda": False, "motivo": None}
    llamadas = (tmp_path / "invocaciones.txt").read_text(encoding="utf-8").splitlines()
    assert llamadas[0].startswith("actuar --config ")
    assert "--papel codigo --accion reiniciar" in llamadas[0]


def test_actuar_rechaza_lo_que_no_es_reiniciar_o_recalibrar_sin_llamar_al_binario(tmp_path: Path) -> None:
    binario = _binario_que_actua(tmp_path)
    cliente = _app(tmp_path, binario)
    assert cliente.post("/v1/traje/actuar", json={"accion": "apagar", "papel": "codigo"}).status_code == 422
    assert cliente.post("/v1/traje/actuar", json={"accion": "reiniciar", "papel": "todo"}).status_code == 422
    assert not (tmp_path / "invocaciones.txt").exists()


def test_actuar_que_falla_dice_el_motivo_del_traje(tmp_path: Path) -> None:
    binario = _binario_que_actua(tmp_path, falla=True)
    respuesta = _app(tmp_path, binario).post("/v1/traje/actuar", json={"accion": "recalibrar", "papel": "charla"})
    assert respuesta.status_code == 409
    assert "otra calibración en curso" in respuesta.json()["detail"]


def test_solo_nube_pone_y_saca_la_marca_y_devuelve_el_estado(tmp_path: Path) -> None:
    config = tmp_path / "config"
    config.mkdir()
    cliente = _app(config, _binario_que_actua(tmp_path))
    assert cliente.post("/v1/traje/solo-nube", json={"activo": True}).status_code == 200
    assert (config / "solo-nube").exists()
    assert cliente.post("/v1/traje/solo-nube", json={"activo": False}).status_code == 200
    assert not (config / "solo-nube").exists()
    # Sacarla dos veces no es error.
    assert cliente.post("/v1/traje/solo-nube", json={"activo": False}).status_code == 200


def test_sin_binario_el_estado_dice_solo_nube_desde_la_marca(tmp_path: Path) -> None:
    (tmp_path / "solo-nube").touch()
    cuerpo = _app(tmp_path, tmp_path / "no-existe").get("/v1/traje").json()
    assert cuerpo["solo_nube"] is True


def _app_con_cuidador(config: Path, binario: Path, completar=None) -> TestClient:
    from daimon_host.routes.traje_routes import Traje
    from daimon_host.traje_cuidador import Cuidador

    app = FastAPI()
    traje = Traje(config=lambda: config, binario=binario)
    app.include_router(build_traje_router(traje=traje, cuidador=Cuidador(config=lambda: config, completar=completar)))
    return TestClient(app)


def test_cuidador_se_lee_y_se_elige(tmp_path: Path) -> None:
    cliente = _app_con_cuidador(tmp_path, _binario_que_actua(tmp_path))
    assert cliente.get("/v1/traje/cuidador").json() == {"modelo": "local"}
    assert cliente.put("/v1/traje/cuidador", json={"modelo": "nube"}).json() == {"modelo": "nube"}
    assert cliente.get("/v1/traje/cuidador").json() == {"modelo": "nube"}
    assert cliente.put("/v1/traje/cuidador", json={"modelo": "otro"}).status_code == 422


def test_aviso_trae_lo_nuevo_del_vigia(tmp_path: Path) -> None:
    _escribir_log(tmp_path, [json.dumps(_accion(500, "codigo", "reiniciar"))])
    cliente = _app_con_cuidador(tmp_path, _binario_que_actua(tmp_path))
    cuerpo = cliente.get("/v1/traje/aviso", params={"desde": 100}).json()
    assert cuerpo["aviso"]["id"] == "accion:500"
    assert "Reinicié el código" in cuerpo["aviso"]["texto"]
    assert cliente.get("/v1/traje/aviso", params={"desde": 500}).json()["aviso"] is None
