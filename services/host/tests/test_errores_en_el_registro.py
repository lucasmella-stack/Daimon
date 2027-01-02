"""Lo que falla y no corta nada queda en el registro: antes se tragaba y nadie se enteraba."""

from __future__ import annotations

import asyncio
import builtins
import os
import sys
from types import SimpleNamespace

import httpx
import pytest

from daimon_host import hardware, onboarding, proposals
from daimon_host.agent_kernel import _base
from daimon_host.agents import openai_agent
from daimon_host.backends import local_switch, local_team
from daimon_host.routes import bot_computer_routes


@pytest.fixture(autouse=True)
def _desde_warning(caplog):
    caplog.set_level("WARNING")  # el host de todos los días escribe de ahí para arriba


def _sin_permiso(*_args, **_kwargs):
    raise PermissionError("sin permiso")


def test_la_memoria_que_no_se_pudo_medir(monkeypatch, caplog):
    monkeypatch.setitem(sys.modules, "psutil", SimpleNamespace(virtual_memory=_sin_permiso))
    assert hardware._detect_ram_gb() >= 0
    assert "memoria" in caplog.text and "sin permiso" in caplog.text


def test_sin_psutil_no_se_queja(monkeypatch, caplog):
    """Es opcional: que falte no es una falla."""
    real = builtins.__import__

    def sin_psutil(name, *args, **kwargs):
        if name == "psutil":
            raise ImportError(name)
        return real(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", sin_psutil)
    hardware._detect_ram_gb()
    assert caplog.text == ""


def test_el_disco_que_no_se_pudo_mirar(monkeypatch, caplog):
    monkeypatch.setattr(proposals.shutil, "disk_usage", _sin_permiso)
    assert proposals.scan_system() == []
    assert "disco" in caplog.text


def test_el_repo_donde_git_no_corrio(monkeypatch, caplog, tmp_path):
    monkeypatch.setattr(proposals.subprocess, "run", _sin_permiso)
    assert proposals._run_git(tmp_path, ["status"]) is None
    assert str(tmp_path) in caplog.text


def test_las_dependencias_que_no_se_pudieron_leer(caplog, tmp_path):
    (tmp_path / "pyproject.toml").write_text("esto no es toml [", encoding="utf-8")
    (tmp_path / "requirements.txt").mkdir()
    assert onboarding.scan_python_deps(tmp_path) == set()
    assert "pyproject.toml" in caplog.text and "requirements.txt" in caplog.text


def test_la_carpeta_de_descargas_que_no_se_pudo_leer(caplog, tmp_path):
    (tmp_path / ".config" / "user-dirs.dirs").mkdir(parents=True)
    assert bot_computer_routes.carpeta_descargas(tmp_path) == tmp_path / "Downloads"
    assert "user-dirs.dirs" in caplog.text


def test_sin_user_dirs_no_se_queja(caplog, tmp_path):
    bot_computer_routes.carpeta_descargas(tmp_path)
    assert caplog.text == ""


@pytest.mark.skipif(os.name == "nt", reason="en Windows la carpeta ya es de la persona")
def test_la_base_que_quedo_abierta_a_otros_se_dice_una_vez(monkeypatch, caplog, tmp_path):
    monkeypatch.setattr(_base.os, "chmod", _sin_permiso)
    monkeypatch.setattr(_base, "_permisos_avisados", set())
    base = tmp_path / "kernel.db"
    base.touch()
    store = SimpleNamespace(path=base)
    for _ in range(2):  # corre en cada conexión: no llena el registro
        _base._KernelBase._endurecer_permisos(store)
    assert caplog.text.count("kernel.db") == 1


def test_el_equipo_local_que_dejo_de_contestar_se_dice_una_vez(monkeypatch, caplog):
    def caido(*_args, **_kwargs):
        raise httpx.ConnectError("nadie escucha")

    monkeypatch.setattr(local_team.httpx, "get", caido)
    modelo = SimpleNamespace(base_url="http://127.0.0.1:1", model_id="m")
    team = local_team.LocalTeamBackend(modelo, modelo)
    for _ in range(3):
        team._health_until = 0.0
        assert team.team_status()["ready"] is False
    assert caplog.text.count("nadie escucha") == 1


def test_la_eleccion_de_modelo_que_no_se_pudo_leer(caplog, tmp_path):
    assert local_switch.read_selection(tmp_path) == {}  # una carpeta: no es «todavía no eligió»
    assert str(tmp_path) in caplog.text
    caplog.clear()
    assert local_switch.read_selection(tmp_path / "no-esta") == {}
    assert caplog.text == ""


def test_un_pedazo_roto_de_la_respuesta_de_la_nube(caplog):
    """Ese texto se perdió: queda dicho, sin copiarlo (es de la charla de la persona)."""
    partes = ["data: {roto", 'data: {"choices":[{"delta":{"content":"hola"},"finish_reason":"stop"}]}', "data: [DONE]"]

    async def pedir() -> dict:
        transporte = httpx.MockTransport(lambda _req: httpx.Response(200, text="\n\n".join(partes)))

        async def mostrar(_texto: str) -> None: ...

        async with httpx.AsyncClient(transport=transporte) as client:
            return await openai_agent._post_stream(client, "http://nube.test/v1", {}, {}, mostrar)

    assert asyncio.run(pedir())["choices"][0]["message"]["content"] == "hola"
    assert "no es JSON" in caplog.text and "roto" not in caplog.text
