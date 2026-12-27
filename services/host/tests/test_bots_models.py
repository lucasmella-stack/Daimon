"""El catálogo del selector de modelo de un bot: el local y los de cada conexión con clave."""

from __future__ import annotations

from types import SimpleNamespace

from daimon_host.bots.models import model_catalog


class Connections:
    def __init__(self, *connections: tuple[SimpleNamespace, bool, bool]) -> None:
        self._rows = connections

    def list(self) -> list[dict]:
        return [{"id": c.id, "api_key_configured": key, "active": active} for c, key, active in self._rows]

    def get(self, connection_id: str) -> SimpleNamespace | None:
        return next((c for c, _key, _active in self._rows if c.id == connection_id), None)


def _connection(id_: str, provider: str, default: str, models: list[str]) -> SimpleNamespace:
    return SimpleNamespace(id=id_, provider=provider, default_model=default, models=models)


def test_lista_el_local_y_los_modelos_de_cada_conexion_con_clave():
    connections = Connections(
        (_connection("pc_1", "deepseek", "deepseek-flash", ["deepseek-flash", "deepseek-v4-pro"]), True, True),
        (
            _connection("pc_2", "xiaomi", "mimo-v2.5-pro", ["mimo-v2.5-pro", "mimo-v2.5-tts", "mimo-v2.5-asr"]),
            True,
            False,
        ),
        (_connection("pc_3", "zhipu", "glm-5.2", ["glm-5.2"]), False, False),
    )

    catalog = model_catalog(connections, environ={"DAIMON_LLM_MODEL": "qwen3-vl-30b"})

    assert catalog["local"] == {"ref": "local", "model": "qwen3-vl-30b", "provider": None, "variants": []}
    # Sin clave no se ofrece; lo que no conversa (voz, transcripción) tampoco.
    assert [m["ref"] for m in catalog["cloud"]] == [
        "connection:pc_1/deepseek-flash",
        "connection:pc_1/deepseek-v4-pro",
        "connection:pc_2/mimo-v2.5-pro",
    ]
    assert catalog["cloud_default"] == "connection:pc_1/deepseek-flash"
    pro = next(m for m in catalog["cloud"] if m["model"] == "deepseek-v4-pro")
    assert "high" in pro["variants"]


def test_sin_conexiones_sólo_queda_el_local():
    catalog = model_catalog(None, environ={})
    assert catalog["cloud"] == [] and catalog["cloud_default"] is None
    assert catalog["local"]["ref"] == "local"


def test_cloud_sólo_equivale_a_un_modelo_que_está_en_la_lista():
    """Si el modelo por defecto de la conexión activa no conversa (voz), `cloud` no apunta a nada de la lista."""
    connections = Connections((_connection("pc_1", "xiaomi", "mimo-v2.5-tts", ["mimo-v2.5-pro"]), True, True))

    catalog = model_catalog(connections, environ={})

    assert [m["ref"] for m in catalog["cloud"]] == ["connection:pc_1/mimo-v2.5-pro"]
    assert catalog["cloud_default"] is None


def test_los_gratis_de_una_conexion_van_marcados():
    openrouter = _connection("pc_9", "openrouter", "openrouter/free", ["a/pago", "b/gratis:free"])
    openrouter.free_models = ["openrouter/free", "b/gratis:free"]

    catalog = model_catalog(Connections((openrouter, True, False)), environ={})

    assert {m["model"]: m.get("free", False) for m in catalog["cloud"]} == {
        "openrouter/free": True,
        "a/pago": False,
        "b/gratis:free": True,
    }


def test_cada_modelo_de_la_nube_lleva_su_nombre_real(monkeypatch):
    """El bot y la charla nombran igual al modelo: no `deepseek-flash` en uno y V4.1 Flash en otro."""
    from daimon_host import reasoning_variants

    catalogo = {"deepseek": {"models": {"deepseek-flash": {"name": "DeepSeek V4.1 Flash 1017"}}}}
    monkeypatch.setattr(reasoning_variants, "_catalog", catalogo)
    connections = Connections(
        (_connection("pc_1", "deepseek", "deepseek-flash", ["deepseek-flash", "deepseek-raro"]), True, True)
    )

    catalog = model_catalog(connections, environ={})

    assert catalog["cloud"][0]["name"] == "DeepSeek V4.1 Flash 1017"
    # Sin nombre publicado no se inventa: el selector cae al id.
    assert "name" not in catalog["cloud"][1]
