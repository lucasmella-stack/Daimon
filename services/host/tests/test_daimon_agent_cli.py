"""`scripts/daimon-agent team` sabe pedir un modelo.

Antes de las etiquetas el CLI heredaba `model_ref="local"` del contrato; ahora
una corrida sin clave de modelo resuelve por el Peón. Sin una forma de pedir la
etiqueta o la referencia, el flujo diario documentado en `README.md` quedaba sin
manija: se podía elegir escritor pero no modelo.

El CLI no se apoya en el host para atrapar su propio bug — mandar las dos claves
falla acá, antes de la request.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

from daimon_host.model_tags import MODEL_TAGS

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "daimon-agent.py"


@pytest.fixture(scope="module")
def cli() -> ModuleType:
    """El script cargado como módulo: tiene guion en el nombre, no es importable."""
    spec = importlib.util.spec_from_file_location("daimon_agent_cli", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _team(cli: ModuleType, *extra: str) -> argparse.Namespace:
    return cli.build_parser().parse_args(["team", "objetivo", "--workspace", "repos/demo", *extra])


def test_the_cli_universe_of_tags_is_the_hosts(cli: ModuleType):
    """El script no importa `daimon_host` (corre con el python del sistema), así
    que su tupla es una copia. Esta es la atadura: una etiqueta nueva en el host
    sin su copia acá rompe este test en vez de quedar sin manija en el CLI."""
    assert cli.MODEL_TAGS == MODEL_TAGS


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_a_tag_travels_as_model_tag(cli: ModuleType, tag: str):
    assert cli._model_fields(_team(cli, "--model-tag", tag)) == {"model_tag": tag}


def test_a_reference_travels_as_model_ref(cli: ModuleType):
    args = _team(cli, "--model-ref", "connection:pc_1/anthropic/claude-opus-5")

    assert cli._model_fields(args) == {"model_ref": "connection:pc_1/anthropic/claude-opus-5"}


def test_without_a_choice_no_model_key_travels_and_the_host_resolves_by_default(cli: ModuleType):
    assert cli._model_fields(_team(cli)) == {}


def test_both_at_once_fail_before_sending_anything(cli: ModuleType):
    args = _team(cli, "--model-tag", "arquitecto", "--model-ref", "local")

    with pytest.raises(cli.CliError, match="no los dos"):
        cli._model_fields(args)


def test_an_unknown_tag_is_rejected_by_the_parser(cli: ModuleType):
    with pytest.raises(SystemExit):
        _team(cli, "--model-tag", "jefe")


def _decidir(cli: ModuleType, monkeypatch, decision: str) -> list[dict]:
    pedidos: list[dict] = []
    monkeypatch.setattr(cli, "_last_run", lambda run_id: "run_x")
    monkeypatch.setattr(cli, "_snapshot", lambda run_id: {"approvals": [{"id": "apr_x", "status": "pending"}]})
    monkeypatch.setattr(cli, "_request", lambda *a: pedidos.append({"args": a}))
    cli.command_decide(argparse.Namespace(run_id=None, approval_id=None, all=False), decision)
    return pedidos


def test_aprobar_lleva_la_clave_y_rechazar_no(cli: ModuleType, monkeypatch, tmp_path):
    from daimon_host import approval_key

    archivo = tmp_path / "approval.key"
    archivo.write_text("clave-de-prueba\n", encoding="utf-8")
    monkeypatch.setattr(approval_key, "approval_key_path", lambda: archivo)
    monkeypatch.setattr(cli, "BASE_URL", "http://127.0.0.1:8180")

    assert _decidir(cli, monkeypatch, "approved")[0]["args"][3] == {approval_key.APPROVAL_HEADER: "clave-de-prueba"}
    assert _decidir(cli, monkeypatch, "rejected")[0]["args"][3] is None


def test_la_clave_no_viaja_a_otro_host(cli: ModuleType, monkeypatch):
    monkeypatch.setattr(cli, "BASE_URL", "http://otra-maquina:8180")

    with pytest.raises(cli.CliError, match="máquina donde corre Daimon"):
        _decidir(cli, monkeypatch, "approved")
