"""Poner en uso un modelo del catálogo: qué se escribe, en qué orden y cómo se deshace."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from daimon_host import usar_modelo
from daimon_host.model_catalog import catalog_model
from daimon_host.usar_modelo import (
    Layout,
    UseError,
    active_model,
    apply,
    has_local_model,
    plan,
    read_env,
    revert,
    set_env_value,
    switch,
)


def _install(layout: Layout, model_id: str, folder: str = "catalogo") -> None:
    """Los archivos del modelo, del tamaño que dice el catálogo (huecos: no ocupan disco)."""
    for file in catalog_model(model_id).files:
        path = layout.models / folder / model_id / file.name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as handle:
            handle.truncate(file.size)


@pytest.fixture()
def layout(tmp_path: Path) -> Layout:
    """Una instalación con Daimon-O en uso, como la de referencia."""
    made = Layout(root=tmp_path / "daimon", models=tmp_path / "modelos")
    made.env_file.parent.mkdir(parents=True)
    made.env_file.write_text("DAIMON_API_KEY=secreta\nDAIMON_LOCAL_NUCLEO=1\nDAIMON_HOST_PORT=8180\n", encoding="utf-8")
    made.env_file.chmod(0o600)
    made.runtime.mkdir()
    engine = made.models / "motor" / "bin" / "llama-server"
    engine.parent.mkdir(parents=True)
    engine.write_text("#!/bin/sh\n", encoding="utf-8")
    engine.chmod(0o755)
    _install(made, "daimon-o")
    return made


def test_el_modelo_en_uso_sale_de_los_dos_interruptores(layout: Layout) -> None:
    assert active_model(layout) == "daimon-o"
    set_env_value(layout.env_file, "DAIMON_LOCAL_NUCLEO", "0")
    assert active_model(layout) is None  # sin `local-model.env` no hay modelo configurado
    layout.plain_config.write_text("DAIMON_LLM_GGUF='/m/con espacio/gemma-4-E4B-it-Q4_0.gguf'\n", encoding="utf-8")
    assert active_model(layout) == "gemma-4-e4b"
    # Un alias del catálogo también cuenta, y un archivo cualquiera no es de nadie.
    layout.plain_config.write_text("DAIMON_LLM_GGUF=/m/qwen3-1.7b-q8.gguf\n", encoding="utf-8")
    assert active_model(layout) == "qwen3-1.7b"
    layout.plain_config.write_text("DAIMON_LLM_GGUF=/m/mi-modelo.gguf\n", encoding="utf-8")
    assert active_model(layout) is None
    # Con el selector Local en Ollama, lo que corre no es del catálogo.
    layout.plain_config.write_text("DAIMON_LLM_GGUF=/m/qwen3-1.7b-q8.gguf\n", encoding="utf-8")
    layout.selection_file.write_text("DAIMON_LLM_PROVIDER=ollama\n", encoding="utf-8")
    assert active_model(layout) is None


def test_sabe_si_esta_pc_tiene_un_modelo_propio(layout: Layout) -> None:
    assert has_local_model(layout)  # Daimon-O
    set_env_value(layout.env_file, "DAIMON_LOCAL_NUCLEO", "0")
    assert not has_local_model(layout)  # recién instalada: nada configurado ni en el disco

    # Uno puesto a mano también cuenta, aunque no sea del catálogo; el archivo tiene que estar.
    mine = layout.models / "mi modelo.gguf"
    layout.plain_config.write_text(f"DAIMON_LLM_GGUF='{mine}'\n", encoding="utf-8")
    assert not has_local_model(layout)
    mine.write_bytes(b"x")
    assert has_local_model(layout)

    layout.plain_config.unlink()
    layout.selection_file.write_text("DAIMON_LLM_PROVIDER=ollama\n", encoding="utf-8")
    assert has_local_model(layout)


def test_un_modelo_de_un_motor_recibe_su_perfil_con_lo_bajado_y_el_motor_instalado(layout: Layout) -> None:
    _install(layout, "gemma-4-e4b")
    change = plan("gemma-4-e4b", layout)
    assert change.nucleo == "0"
    profile = change.plain
    assert profile["DAIMON_LLAMA_BIN"] == str(layout.models / "motor" / "bin" / "llama-server")
    assert profile["DAIMON_LLM_GGUF"].endswith("catalogo/gemma-4-e4b/gemma-4-E4B-it-Q4_0.gguf")
    assert profile["DAIMON_LLM_MMPROJ"].endswith("mmproj-gemma-4-E4B-it-Q8_0.gguf")
    assert profile["DAIMON_LLM_ALIAS"] == "gemma4-e4b" and profile["DAIMON_CTX"] == "16384"
    # La imagen entra en una tanda (512) con margen: si no, llama.cpp la rechaza.
    assert int(profile["DAIMON_IMAGE_MAX_TOKENS"]) * 2 <= int(profile["DAIMON_UBATCH"])

    _install(layout, "qwen3-1.7b")
    qwen = plan("qwen3-1.7b", layout).plain
    assert qwen["DAIMON_LLM_MMPROJ"] == "none" and "DAIMON_IMAGE_MAX_TOKENS" not in qwen


def test_un_perfil_ya_puesto_para_ese_modelo_no_se_pisa(layout: Layout, tmp_path: Path) -> None:
    # Afinado a mano, con un archivo que ni siquiera pesa lo que dice el catálogo (una revisión vieja).
    propio = tmp_path / "mio" / "gemma-4-E4B-it-Q4_0.gguf"
    propio.parent.mkdir()
    propio.write_bytes(b"x")
    afinado = f"DAIMON_LLM_GGUF={propio}\nDAIMON_DRAFT_TOKENS=5\n"
    layout.plain_config.write_text(afinado, encoding="utf-8")

    change = plan("gemma-4-e4b", layout)
    apply(change, layout)

    assert change.plain is None
    assert layout.plain_config.read_text(encoding="utf-8") == afinado
    assert read_env(layout.env_file)["DAIMON_LOCAL_NUCLEO"] == "0"
    # Pero si el archivo al que apunta ya no existe, no alcanza con el nombre.
    propio.unlink()
    with pytest.raises(UseError, match="no está instalado entero"):
        plan("gemma-4-e4b", layout)


def test_daimon_o_escribe_sus_dos_configuraciones_solo_si_faltan(layout: Layout) -> None:
    set_env_value(layout.env_file, "DAIMON_LOCAL_NUCLEO", "0")
    change = plan("daimon-o", layout)
    assert sorted(change.nucleo_envs) == ["local-model.codigo.env", "nucleo.env"]
    apply(change, layout)
    assert read_env(layout.runtime / "nucleo.env")["DAIMON_CHARLA_GPU_LAYERS"] == "99"
    assert read_env(layout.env_file)["DAIMON_LOCAL_NUCLEO"] == "1"
    # Con las dos ya escritas (afinadas o no), no se tocan.
    (layout.runtime / "nucleo.env").write_text("DAIMON_CHARLA_GPU_LAYERS=0\n", encoding="utf-8")
    assert plan("daimon-o", layout).nucleo_envs is None


def test_lo_que_no_se_puede_usar_lo_dice_antes_de_tocar_nada(layout: Layout) -> None:
    antes = layout.env_file.read_text(encoding="utf-8")
    for model_id, motivo in (
        ("no-existe", "No existe"),
        ("qwen3-1.7b", "no está instalado entero"),
    ):
        with pytest.raises(UseError, match=motivo):
            plan(model_id, layout)
    # Una copia cortada no es el modelo.
    _install(layout, "qwen3-1.7b")
    cortado = layout.models / "catalogo" / "qwen3-1.7b" / "Qwen3-1.7B-Q8_0.gguf"
    cortado.write_bytes(b"a medias")
    with pytest.raises(UseError, match="no pesa lo que debe"):
        plan("qwen3-1.7b", layout)
    # Sin motor tampoco.
    _install(layout, "qwen3-1.7b")
    (layout.models / "motor" / "bin" / "llama-server").unlink()
    with pytest.raises(UseError, match="Falta el motor"):
        plan("qwen3-1.7b", layout)
    assert layout.env_file.read_text(encoding="utf-8") == antes


def test_aplicar_cambia_solo_lo_suyo_y_deshacer_lo_deja_como_estaba(layout: Layout) -> None:
    _install(layout, "qwen3-1.7b")
    layout.plain_config.write_text("DAIMON_LLM_GGUF=/m/otro.gguf\nDAIMON_CTX=4096\n", encoding="utf-8")
    layout.selection_file.write_text(
        "# del selector\nDAIMON_LLM_PROVIDER=ollama\nDAIMON_OLLAMA_MODEL=llama3\n", encoding="utf-8"
    )
    antes = {
        path: path.read_text(encoding="utf-8") for path in (layout.env_file, layout.plain_config, layout.selection_file)
    }

    change = plan("qwen3-1.7b", layout)
    apply(change, layout)

    env = layout.env_file.read_text(encoding="utf-8")
    assert env == "DAIMON_API_KEY=secreta\nDAIMON_HOST_PORT=8180\nDAIMON_LOCAL_NUCLEO=0\n"
    assert layout.env_file.stat().st_mode & 0o777 == 0o600
    assert read_env(layout.plain_config)["DAIMON_LLM_ALIAS"] == "qwen3-1.7b"
    # Lo que había queda guardado al lado.
    assert change.plain_backup.read_text(encoding="utf-8") == antes[layout.plain_config]
    # El modelo del catálogo lo sirve llama-server: el selector deja de estar en Ollama.
    assert read_env(layout.selection_file) == {"DAIMON_LLM_PROVIDER": "llama-server", "DAIMON_OLLAMA_MODEL": "llama3"}
    assert active_model(layout) == "qwen3-1.7b"

    revert(change, layout)

    assert read_env(layout.env_file) == read_env_text(antes[layout.env_file])
    assert layout.plain_config.read_text(encoding="utf-8") == antes[layout.plain_config]
    assert read_env(layout.selection_file)["DAIMON_LLM_PROVIDER"] == "ollama"
    assert active_model(layout) == "daimon-o"


def read_env_text(text: str) -> dict[str, str]:
    return dict(line.split("=", 1) for line in text.splitlines() if "=" in line and not line.startswith("#"))


def _spy(layout: Layout, results: list[int]):
    """Un lanzador falso que anota qué configuración había cuando lo llamaron."""
    calls: list[tuple[str, str, str | None]] = []

    def launcher(_layout: Layout, action: str) -> int:
        calls.append((action, read_env(layout.env_file).get("DAIMON_LOCAL_NUCLEO", ""), active_model(layout)))
        return results.pop(0) if action == "up" else 0

    return launcher, calls


def test_el_cambio_apaga_con_lo_viejo_y_levanta_con_lo_nuevo(layout: Layout) -> None:
    _install(layout, "qwen3-1.7b")
    launcher, calls = _spy(layout, [0])

    assert switch("qwen3-1.7b", layout, launcher=launcher) is True

    # Apagar con la configuración nueva dejaría vivo al núcleo: el lanzador ya no lo contaría.
    assert calls == [("down", "1", "daimon-o"), ("up", "0", "qwen3-1.7b")]
    status = json.loads(layout.status_file.read_text(encoding="utf-8"))
    assert (status["state"], status["to"], status["from"]) == ("listo", "qwen3-1.7b", "daimon-o")


def test_si_el_modelo_nuevo_no_levanta_vuelve_el_de_antes_y_lo_dice(layout: Layout) -> None:
    _install(layout, "qwen3-1.7b")
    antes = layout.env_file.read_text(encoding="utf-8")
    launcher, calls = _spy(layout, [1, 0])

    assert switch("qwen3-1.7b", layout, launcher=launcher) is False

    assert [(action, model) for action, _nucleo, model in calls] == [
        ("down", "daimon-o"), ("up", "qwen3-1.7b"), ("down", "qwen3-1.7b"), ("up", "daimon-o"),
    ]  # fmt: skip
    assert read_env(layout.env_file) == read_env_text(antes)
    assert not layout.plain_config.exists()
    status = usar_modelo.read_status(layout)
    assert status["state"] == "error"
    assert "Qwen3 1.7B no levantó" in status["error"] and "Quedó en uso el modelo de antes" in status["error"]
    # Y si tampoco vuelve el de antes, no se dice que quedó andando.
    launcher, _ = _spy(layout, [1, 1])
    switch("qwen3-1.7b", layout, launcher=launcher)
    assert "Tampoco volvió el de antes" in usar_modelo.read_status(layout)["error"]


def test_un_modelo_que_no_se_puede_usar_no_apaga_nada(layout: Layout) -> None:
    launcher, calls = _spy(layout, [])
    assert switch("qwen3-1.7b", layout, launcher=launcher) is False
    assert calls == []
    assert "no está instalado entero" in usar_modelo.read_status(layout)["error"]


def test_el_lanzador_corre_con_la_configuracion_de_los_archivos_no_con_la_heredada(
    layout: Layout, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Este proceso nace del host, que trae `DAIMON_LOCAL_NUCLEO=1` del `.env` de antes: para el
    # lanzador el entorno le gana al archivo, así que con eso heredado arrancaría lo viejo.
    launcher = layout.root / "scripts" / "daimon"
    launcher.parent.mkdir(parents=True)
    visto = layout.root / "visto.txt"
    launcher.write_text(
        f'#!/usr/bin/env bash\necho "$1 nucleo=${{DAIMON_LOCAL_NUCLEO:-}} datos=${{DAIMON_DATA_DIR:-}} '
        f'servicios=$DAIMON_SERVICES casa=$HOME" >> "{visto}"\n',
        encoding="utf-8",
    )
    monkeypatch.setenv("DAIMON_LOCAL_NUCLEO", "1")
    monkeypatch.setenv("DAIMON_DATA_DIR", "/datos/del/host")

    assert usar_modelo._launcher(layout, "up") == 0

    assert (
        visto.read_text(encoding="utf-8") == f"up nucleo= datos= servicios=llm,nucleo,host casa={os.environ['HOME']}\n"
    )


def test_no_se_lanza_un_cambio_sobre_otro_ni_hacia_el_que_ya_esta(
    layout: Layout, monkeypatch: pytest.MonkeyPatch
) -> None:
    lanzados: list[list[str]] = []

    class Proceso:
        pid = os.getpid()

    monkeypatch.setattr(usar_modelo.subprocess, "Popen", lambda argv, **_kw: lanzados.append(argv) or Proceso())
    with pytest.raises(UseError, match="ya es el que está en uso"):
        usar_modelo.start_detached("daimon-o", layout)
    with pytest.raises(UseError, match="no está instalado entero"):
        usar_modelo.start_detached("qwen3-1.7b", layout)
    assert lanzados == []

    _install(layout, "qwen3-1.7b")
    usar_modelo.start_detached("qwen3-1.7b", layout)
    assert lanzados[0][-3:] == ["daimon_host.usar_modelo", "cambiar", "qwen3-1.7b"]
    # A la vista de la app antes de que el proceso llegue a escribirlo.
    assert usar_modelo.read_status(layout)["state"] == "cambiando"
    with pytest.raises(UseError, match="Ya hay un cambio de modelo en curso"):
        usar_modelo.start_detached("qwen3-1.7b", layout)
    assert len(lanzados) == 1


def test_un_cambio_que_murio_a_la_mitad_no_queda_cambiando_para_siempre(layout: Layout) -> None:
    layout.status_file.parent.mkdir(parents=True)
    layout.status_file.write_text(
        json.dumps({"state": "cambiando", "to": "qwen3-1.7b", "pid": 2_000_000_000}), encoding="utf-8"
    )
    status = usar_modelo.read_status(layout)
    assert status["state"] == "error" and "se cortó a la mitad" in status["error"]
    assert usar_modelo.read_status(Layout(root=layout.root / "otra", models=layout.models)) is None


def test_el_catalogo_dice_cual_esta_en_uso_cuales_se_pueden_usar_y_que_trae_daimon_o(
    client, monkeypatch: pytest.MonkeyPatch, layout: Layout
) -> None:
    monkeypatch.setattr(usar_modelo, "Layout", lambda: layout)
    monkeypatch.setenv("DAIMON_MODELS_ROOT", str(layout.models))

    catalog = client.get("/v1/models/catalog").json()

    rows = {row["id"]: row for row in catalog["models"]}
    assert [row_id for row_id, row in rows.items() if row["active"]] == ["daimon-o"]
    assert [row_id for row_id, row in rows.items() if row["usable"]] == ["daimon-o"]
    assert rows["daimon-o"]["parts"] == ["Gemma 4 E2B", "GLM-OCR", "Qwen3-VL 2B", "Mellum 2.1"]
    assert rows["gemma-4-e4b"]["parts"] == []
    assert catalog["switch"] is None


def test_usar_por_la_api_lanza_el_cambio_o_dice_por_que_no(
    client, monkeypatch: pytest.MonkeyPatch, layout: Layout
) -> None:
    monkeypatch.setattr(usar_modelo, "Layout", lambda: layout)
    pedidos: list[str] = []
    real = usar_modelo.start_detached

    def start(model_id: str, _layout: Layout | None = None) -> None:
        usar_modelo.plan(model_id, layout)
        if active_model(layout) == model_id:
            raise UseError("Ese modelo ya es el que está en uso.")
        pedidos.append(model_id)

    monkeypatch.setattr(usar_modelo, "start_detached", start)
    rechazo = client.post("/v1/models/qwen3-1.7b/use")
    assert rechazo.status_code == 409 and "no está instalado entero" in rechazo.json()["detail"]
    assert client.post("/v1/models/daimon-o/use").status_code == 409

    _install(layout, "qwen3-1.7b")
    aceptado = client.post("/v1/models/qwen3-1.7b/use")
    assert aceptado.status_code == 202 and aceptado.json() == {"switching": "qwen3-1.7b"}
    assert pedidos == ["qwen3-1.7b"]
    del real


def test_el_host_de_una_rama_no_reinicia_los_motores_de_la_maquina(
    layout: Layout, monkeypatch: pytest.MonkeyPatch
) -> None:
    _install(layout, "qwen3-1.7b")
    (layout.root / ".git").write_text("gitdir: /otro/.git/worktrees/rama\n", encoding="utf-8")
    monkeypatch.setattr(
        usar_modelo.subprocess, "Popen", lambda *_a, **_k: pytest.fail("lanzó el cambio desde una rama")
    )
    with pytest.raises(UseError, match="rama de prueba"):
        usar_modelo.start_detached("qwen3-1.7b", layout)
    assert usar_modelo.read_status(layout) is None


def test_sin_motor_el_cambio_lo_baja_antes_de_apagar_nada(layout: Layout) -> None:
    _install(layout, "qwen3-1.7b")
    engine = layout.models / "motor" / "bin" / "llama-server"
    engine.unlink()
    layout.engine_installer.parent.mkdir(parents=True)
    layout.engine_installer.write_text("#!/bin/sh\n", encoding="utf-8")
    launcher, calls = _spy(layout, [0])
    pedidos: list[str] = []

    # Si no se pudo bajar, lo que estaba andando sigue andando y se dice por qué.
    assert switch("qwen3-1.7b", layout, launcher=launcher, installer=lambda _: 1) is False
    assert calls == []
    assert "No se pudo bajar el motor" in usar_modelo.read_status(layout)["error"]

    def installer(where: Layout) -> int:
        assert calls == []
        pedidos.append(str(where.engine_installer))
        engine.write_text("#!/bin/sh\n", encoding="utf-8")
        return 0

    assert switch("qwen3-1.7b", layout, launcher=launcher, installer=installer) is True
    assert len(pedidos) == 1
    assert str(engine) in layout.plain_config.read_text(encoding="utf-8")


@pytest.mark.skipif(os.name == "nt", reason="el instalador del motor es un script de bash")
def test_instalar_el_motor_corre_el_script_y_con_uno_puesto_no_hace_nada(layout: Layout) -> None:
    layout.engine_installer.parent.mkdir(parents=True)
    layout.engine_installer.write_text('echo "$1 $DAIMON_MODELS_ROOT" >> pedido\nexit 3\n', encoding="utf-8")
    assert usar_modelo.install_engine(layout) == 0
    assert not (layout.root / "pedido").exists()

    (layout.models / "motor" / "bin" / "llama-server").unlink()
    assert usar_modelo.install_engine(layout) == 3
    assert (layout.root / "pedido").read_text(encoding="utf-8") == f"motor {layout.models}\n"


def test_en_windows_baja_el_motor_de_windows_al_mismo_lugar(layout: Layout, monkeypatch: pytest.MonkeyPatch) -> None:
    (layout.models / "motor" / "bin" / "llama-server").unlink()
    monkeypatch.setattr(usar_modelo, "is_windows", lambda: True)
    monkeypatch.setattr(usar_modelo.shutil, "which", lambda _name: None)
    installer = layout.root / "scripts" / "install-llama.ps1"
    installer.parent.mkdir(parents=True)
    installer.write_text("", encoding="utf-8")
    ran: list[list[str]] = []

    def run(command: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
        ran.append(command)
        return subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(usar_modelo.subprocess, "run", run)
    engine = layout.models / "motor" / "bin" / "llama-server.exe"
    assert usar_modelo.find_engine(layout) == engine
    assert usar_modelo.install_engine(layout) == 0
    assert ran[0][0] == "powershell.exe" and str(installer) in ran[0]
    assert ran[0][-4:] == ["-Tag", usar_modelo.ENGINE_TAG, "-Destination", str(engine.parent)]


def test_linux_y_windows_bajan_la_misma_version_del_motor() -> None:
    script = (Path(__file__).resolve().parents[3] / "scripts" / "daimon-o").read_text(encoding="utf-8")
    assert f"\nPINNED_TAG={usar_modelo.ENGINE_TAG}\n" in script


@pytest.mark.parametrize(("cores", "threads"), [(2, 2), (4, 3), (6, 4), (8, 6), (12, 10), (32, 10)])
def test_el_motor_deja_un_nucleo_libre_en_una_pc_chica_y_dos_en_el_resto(cores, threads):
    assert usar_modelo.engine_threads(cores) == threads
