"""Los CLIs por suscripción: dónde se buscan, qué se le cuenta al panel y si de verdad contestan."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.agent_kernel import AgentKernelStore
from daimon_host.agent_kernel.routes import build_agent_kernel_router
from daimon_host.agent_runtime import cli_catalog
from daimon_host.agent_runtime.cli_catalog import CLI_MODEL, cli_status, ensure_user_bins_on_path, probe_cli


def _fake_bin(folder: Path, name: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    target.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    target.chmod(0o755)


@pytest.fixture
def home(tmp_path, monkeypatch):
    """Un HOME y un PATH propios: nada de lo instalado en la máquina se cuela en la prueba."""
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("PATH", str(tmp_path / "vacio"))
    return tmp_path


def _runner(code: int, stdout: str = "", stderr: str = ""):
    calls: list[list[str]] = []

    async def run(args, cwd, env, timeout):
        calls.append(args)
        return code, stdout, stderr

    return run, calls


def test_encuentra_un_cli_instalado_fuera_del_path_del_host(home):
    """24/11: opencode vivía en ~/.opencode/bin y el panel decía «no instalado»."""
    _fake_bin(home / ".opencode" / "bin", "opencode")

    rows = {row["id"]: row for row in cli_status()}

    assert rows["opencode"]["installed"] is True
    assert rows["opencode-qwen"]["installed"] is True  # el revisor del Equipo corre sobre opencode
    assert rows["codex"]["installed"] is False
    assert rows["codex"]["install"].startswith("npm install -g --prefix ~/.local @openai/codex")
    assert {"claude-code", "codex", "opencode", "antigravity", "qwen-code"} <= set(rows)
    # Claude Code deja elegir el modelo; van sus alias, que siguen solos al más nuevo de cada familia.
    assert [m["id"] for m in rows["claude-code"]["models"]] == ["fable", "opus", "sonnet", "haiku"]
    assert rows["claude-code"]["models"][1] == {"id": "opus", "label": "Opus"}
    assert rows["codex"]["models"] == []
    assert (
        rows["claude-code"]["efforts"] == ["low", "medium", "high", "xhigh", "max"] and rows["codex"]["efforts"] == []
    )


def test_los_modelos_de_claude_salen_de_la_lista_del_programa_con_su_version(home, monkeypatch):
    """«que diga Fable 5.2, porque si no no se sabe qué Fable es», y completo.
    El programa guarda y actualiza esa lista: un modelo nuevo aparece sin tocar Daimon."""
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    _fake_bin(home / ".local" / "bin", "claude")
    known = [
        "claude-sonnet-5",
        "claude-opus-4-5-20251101",
        "claude-fable-5-2",
        "claude-opus-5-5",
        "claude-haiku-5-5",
        "claude-fable-5",
        "claude-nova-6-1",
        "gpt-5",
        "claude-",
        7,
    ]
    (home / ".claude.json").write_text(
        json.dumps(
            {"additionalModelCostsCache": {str(k): {"inputTokens": 1} for k in known}, "oauthAccount": {"x": 1}}
        ),
        encoding="utf-8",
    )

    models = next(row for row in cli_status() if row["id"] == "claude-code")["models"]

    # Por familia (la más capaz primero; una nueva, al final) y del más nuevo al más viejo.
    assert [(m["id"], m["label"]) for m in models] == [
        ("claude-fable-5-2", "Fable 5.2"),
        ("claude-fable-5", "Fable 5"),
        ("claude-opus-5-5", "Opus 5.5"),
        ("claude-opus-4-5-20251101", "Opus 4.5"),
        ("claude-sonnet-5", "Sonnet 5"),
        ("claude-haiku-5-5", "Haiku 5.5"),
        ("claude-nova-6-1", "Nova 6.1"),
    ]
    assert all(CLI_MODEL.match(m["id"]) for m in models)


@pytest.mark.parametrize(
    ("answers", "signed"),
    [
        ('{"loggedIn": false, "authMethod": "none"}', False),
        ('{"loggedIn": true}', True),
        ("no es json", None),
        ('{"otra": 1}', None),
    ],
)
def test_instalado_no_es_con_la_sesion_iniciada_y_se_le_pregunta_al_programa(home, monkeypatch, answers, signed):
    """30/11: Claude Code estaba instalado y sin sesión; el pedido fallaba al correr con «unavailable».
    `claude auth status` lo dice sin gastar; sale con código 1 cuando no hay sesión."""
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    folder = home / ".local" / "bin"
    folder.mkdir(parents=True)
    fake = folder / "claude"
    fake.write_text(f'#!/bin/sh\n[ "$1 $2" = "auth status" ] || exit 9\necho \'{answers}\'\nexit 1\n', encoding="utf-8")
    fake.chmod(0o755)

    rows = {row["id"]: row for row in cli_status()}

    assert rows["claude-code"]["signedIn"] is signed
    assert "signedIn" not in rows["codex"]


def test_si_el_programa_no_contesta_a_tiempo_no_se_afirma_nada_de_la_sesion(home, monkeypatch):
    import subprocess

    from daimon_host.agent_runtime import cli_catalog

    _fake_bin(home / ".local" / "bin", "claude")
    cli_catalog.ensure_user_bins_on_path()

    def slow(*_args, **_kwargs):
        raise subprocess.TimeoutExpired(cmd="claude", timeout=5)

    monkeypatch.setattr(cli_catalog.subprocess, "run", slow)
    assert cli_catalog.claude_signed_in() is None

    def broken(*_args, **_kwargs):
        raise OSError("no se pudo ejecutar")

    monkeypatch.setattr(cli_catalog.subprocess, "run", broken)
    assert cli_catalog.claude_signed_in() is None
    # Sin el programa instalado ni se intenta.
    monkeypatch.setattr(cli_catalog.shutil, "which", lambda _name: None)
    assert cli_catalog.claude_signed_in() is None


@pytest.mark.parametrize("content", ["{no es json", "[]", '{"additionalModelCostsCache": []}', "{}"])
def test_sin_lista_del_programa_se_ofrecen_sus_alias(home, monkeypatch, content):
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    (home / ".claude.json").write_text(content, encoding="utf-8")
    models = next(row for row in cli_status() if row["id"] == "claude-code")["models"]
    assert [m["id"] for m in models] == ["fable", "opus", "sonnet", "haiku"]


def test_probar_claude_usa_el_modelo_liviano_y_no_carga_los_conectores(home):
    """1/12: «Probar» corría con el modelo por defecto del programa y cargaba los ~140 conectores de
    la cuenta sólo para contestar «ok»."""
    from daimon_host.agent_runtime.cli_catalog import cli_info

    probe = cli_info("claude-code").probe
    assert probe[probe.index("--model") + 1] == "haiku"
    assert "--strict-mcp-config" in probe and "--no-session-persistence" in probe
    assert probe[probe.index("--tools") + 1] == ""


def test_sumar_carpetas_al_path_no_las_repite_ni_inventa_las_que_no_existen(home, monkeypatch):
    _fake_bin(home / ".local" / "bin", "claude")
    ensure_user_bins_on_path()
    ensure_user_bins_on_path()

    import os

    path = os.environ["PATH"].split(os.pathsep)
    assert path.count(str(home / ".local" / "bin")) == 1
    assert str(home / ".bun" / "bin") not in path


def test_probar_un_cli_que_contesta_dice_listo(home):
    _fake_bin(home / ".local" / "bin", "codex")
    run, calls = _runner(0, stdout="ok\n")

    result = asyncio.run(probe_cli("codex", run))

    assert result == {"id": "codex", "ok": True, "state": "listo", "detail": "Contesta."}
    assert calls[0][:2] == ["codex", "exec"]


def test_claude_con_la_sesion_vencida_no_pasa_por_listo_aunque_exista(home):
    """Lo que pasó el 24/11: instalado, y al correrlo «OAuth session expired»."""
    _fake_bin(home / ".local" / "bin", "claude")
    said = "Failed to authenticate: OAuth session expired and could not be refreshed"
    # Claude Code puede salir en 0 con el error adentro del JSON: se lee el JSON.
    run, _ = _runner(0, stdout=json.dumps({"type": "result", "is_error": True, "result": said}))

    result = asyncio.run(probe_cli("claude-code", run))

    assert result["ok"] is False
    assert result["state"] == "sin sesión"
    assert said in result["detail"]


def test_un_fallo_que_no_es_de_sesion_se_muestra_tal_cual(home):
    _fake_bin(home / ".local" / "bin", "agy")
    run, _ = _runner(1, stderr="aviso\nquota exceeded for this model\n")

    result = asyncio.run(probe_cli("antigravity", run))

    assert result["state"] == "con problema"
    assert result["detail"] == "quota exceeded for this model"


def test_un_cli_que_no_esta_no_se_corre(home):
    run, calls = _runner(0)

    result = asyncio.run(probe_cli("qwen-code", run))

    assert result["state"] == "no instalado"
    assert calls == []


def test_un_cli_que_se_cuelga_se_corta_y_se_dice(home):
    _fake_bin(home / ".local" / "bin", "opencode")

    async def hangs(args, cwd, env, timeout):
        raise TimeoutError

    result = asyncio.run(probe_cli("opencode", hangs))

    assert result["state"] == "con problema"
    assert "No contestó" in result["detail"]


def test_la_prueba_no_le_pasa_secretos_al_cli(home, monkeypatch):
    _fake_bin(home / ".local" / "bin", "codex")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-secreta")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-otra")
    seen: dict[str, str] = {}

    async def run(args, cwd, env, timeout):
        seen.update(env)
        return 0, "ok", ""

    asyncio.run(probe_cli("codex", run))

    assert "PATH" in seen
    assert "ANTHROPIC_API_KEY" not in seen
    assert "DEEPSEEK_API_KEY" not in seen


def test_la_ruta_de_prueba_contesta_y_un_cli_desconocido_da_404(home, tmp_path, monkeypatch):
    _fake_bin(home / ".local" / "bin", "codex")
    run, _ = _runner(0, stdout="ok")
    monkeypatch.setattr("daimon_host.agent_runtime._base._default_cli_runner", run)
    app = FastAPI()
    app.include_router(build_agent_kernel_router(AgentKernelStore(tmp_path / "kernel.db")))
    client = TestClient(app)

    assert client.post("/v1/agent-kernel/cli-agents/codex/probe").json()["state"] == "listo"
    assert client.post("/v1/agent-kernel/cli-agents/nadie/probe").status_code == 404


def test_el_motivo_que_se_muestra_no_lleva_claves_impresas_por_el_cli(home):
    _fake_bin(home / ".local" / "bin", "agy")
    run, _ = _runner(1, stderr="request failed: Authorization: Bearer sk-ant-abcdefghijklmnopqrstuvwxyz0123456789\n")

    result = asyncio.run(probe_cli("antigravity", run))

    assert "sk-ant-abcdefghijklmnopqrstuvwxyz0123456789" not in result["detail"]
    assert result["ok"] is False


def test_los_tokens_y_contrasenas_del_entorno_no_llegan_al_cli(home, monkeypatch):
    _fake_bin(home / ".local" / "bin", "codex")
    for name in ("GITHUB_TOKEN", "HF_TOKEN", "AWS_SECRET_ACCESS_KEY", "DB_PASSWORD", "PGPASSWORD"):
        monkeypatch.setenv(name, "valor-secreto-123456")
    monkeypatch.setenv("LANG", "es_AR.UTF-8")
    seen: dict[str, str] = {}

    async def run(args, cwd, env, timeout):
        seen.update(env)
        return 0, "ok", ""

    asyncio.run(probe_cli("codex", run))

    assert not {"GITHUB_TOKEN", "HF_TOKEN", "AWS_SECRET_ACCESS_KEY", "DB_PASSWORD", "PGPASSWORD"} & set(seen)
    assert seen["LANG"] == "es_AR.UTF-8"


def test_en_windows_las_ordenes_para_instalar_son_las_de_windows(home, monkeypatch):
    """El botón «Instalar» dejaba `curl … | bash` escrito en una PowerShell (29/12)."""
    monkeypatch.setattr(cli_catalog, "is_windows", lambda: True)
    installs = {row["id"]: row["install"] for row in cli_status() if "install" in row}

    assert installs["claude-code"] == "irm https://claude.ai/install.ps1 | iex"
    assert installs["codex"] == "npm install -g @openai/codex"
    assert not [order for order in installs.values() if "bash" in order or "~/" in order]


def test_encuentra_los_programas_donde_windows_los_deja(home):
    _fake_bin(home / "AppData" / "Roaming" / "npm", "codex")
    _fake_bin(home / "AppData" / "Local" / "agy" / "bin", "agy")

    rows = {row["id"]: row for row in cli_status()}

    assert rows["codex"]["installed"] is True and rows["antigravity"]["installed"] is True
