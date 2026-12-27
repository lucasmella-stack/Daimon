"""Etiquetas de modelo: Arquitecto y Peón.

La regla que estos tests hacen imposible de romper: **toda etiqueta resuelve a
un `model_ref` que `resolve_agent_endpoint` entiende, o falla ruidoso con el
nombre de la etiqueta**. Se enumera `MODEL_TAGS` entero en vez de probar una:
una etiqueta nueva que no resuelva rompe el test sola.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from daimon_host.agents.endpoints import resolve_agent_endpoint
from daimon_host.model_tags import (
    DEFAULT_TEAM_TAG,
    LOCAL_TARGET,
    MODEL_TAG_LABELS,
    MODEL_TAGS,
    TagTarget,
    TagUnassignedError,
    resolve_tag,
)
from daimon_host.provider_connections import ProviderConnectionStore


@pytest.fixture
def store(tmp_path: Path) -> ProviderConnectionStore:
    return ProviderConnectionStore(config_path=tmp_path / "host.json")


def _openrouter(store: ProviderConnectionStore, label: str = "or") -> dict:
    return store.create(provider="openrouter", label=label, base_url=None, default_model=None, api_key="k")


def test_the_universe_is_exactly_two_tags_with_a_visible_label_each():
    assert MODEL_TAGS == ("arquitecto", "peon")
    assert set(MODEL_TAG_LABELS) == set(MODEL_TAGS)
    assert MODEL_TAG_LABELS["peon"] == "Peón"
    assert DEFAULT_TEAM_TAG in MODEL_TAGS


def test_a_fresh_store_points_every_tag_at_the_local_model(store: ProviderConnectionStore):
    """Todo en local hasta que la persona elija otra cosa: el comportamiento
    de antes de las etiquetas, que es con el que tiene que arrancar."""
    targets = store.tag_targets()

    assert set(targets) == set(MODEL_TAGS)
    assert targets == {tag: TagTarget(target=LOCAL_TARGET) for tag in MODEL_TAGS}


def test_assigning_a_tag_to_a_connection_produces_the_full_connection_model_ref(store: ProviderConnectionStore):
    """B7 cierra acá: la gramática `connection:<id>/<modelo>` tiene productor."""
    created = _openrouter(store)

    targets = store.assign_tag("peon", created["id"])

    assert targets["peon"] == TagTarget(target=created["id"], model="meta-llama/llama-3.3-70b-instruct")
    assert resolve_tag(targets, "peon") == f"connection:{created['id']}/meta-llama/llama-3.3-70b-instruct"


def test_a_tag_can_pin_a_specific_model_of_the_connection(store: ProviderConnectionStore):
    """Opus y Fable entran por OpenRouter: la misma conexión sirve modelos
    distintos por etiqueta, sin crear una conexión por modelo."""
    created = _openrouter(store)

    store.assign_tag("arquitecto", created["id"], model="anthropic/claude-opus-5")
    store.assign_tag("peon", created["id"], model="qwen/qwen3-coder")

    targets = store.tag_targets()
    assert targets["arquitecto"] == TagTarget(target=created["id"], model="anthropic/claude-opus-5")
    assert targets["peon"] == TagTarget(target=created["id"], model="qwen/qwen3-coder")
    assert store.get(created["id"]).tags == {"arquitecto": "anthropic/claude-opus-5", "peon": "qwen/qwen3-coder"}


def test_a_tag_lives_in_exactly_one_place(store: ProviderConnectionStore):
    first = _openrouter(store, "a")
    second = _openrouter(store, "b")

    store.assign_tag("peon", first["id"])
    store.assign_tag("peon", second["id"])
    assert store.get(first["id"]).tags == {}
    assert store.tag_targets()["peon"].target == second["id"]

    store.assign_tag("peon", LOCAL_TARGET)
    assert store.get(second["id"]).tags == {}
    assert store.tag_targets()["peon"] == TagTarget(target=LOCAL_TARGET)

    store.assign_tag("peon", first["id"])
    assert store.tag_targets()["peon"].target == first["id"]


def test_assignments_survive_a_restart(tmp_path: Path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = _openrouter(store)
    store.assign_tag("arquitecto", created["id"], model="anthropic/claude-opus-5")
    store.assign_tag("peon", LOCAL_TARGET)

    restarted = ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert restarted.tag_targets() == store.tag_targets()
    assert restarted.get(created["id"]).tags == {"arquitecto": "anthropic/claude-opus-5"}


def test_clearing_a_tag_leaves_it_without_a_target(store: ProviderConnectionStore):
    targets = store.clear_tag("peon")

    assert targets["peon"] is None
    assert (
        ProviderConnectionStore(metadata_path=store.metadata_path, secrets_path=store.secrets_path).tag_targets()[
            "peon"
        ]
        is None
    )


def test_deleting_a_connection_unassigns_its_tags_instead_of_inventing_a_target(store: ProviderConnectionStore):
    created = _openrouter(store)
    store.assign_tag("arquitecto", created["id"])
    store.assign_tag("peon", created["id"])

    assert store.delete(created["id"]) is True

    targets = store.tag_targets()
    assert targets["arquitecto"] is None
    assert targets["peon"] is None


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_every_tag_resolves_to_a_real_endpoint_or_fails_loud(store: ProviderConnectionStore, tag: str):
    created = _openrouter(store)
    store.assign_tag(tag, created["id"], model="anthropic/claude-opus-5")
    endpoint = resolve_agent_endpoint(resolve_tag(store.tag_targets(), tag), connections=store, environ={})
    assert endpoint.base_url == "https://openrouter.ai/api/v1"
    assert endpoint.model == "anthropic/claude-opus-5"
    assert endpoint.api_key == "k"

    store.assign_tag(tag, LOCAL_TARGET)
    local = resolve_agent_endpoint(resolve_tag(store.tag_targets(), tag), connections=store, environ={})
    assert local.base_url == "http://127.0.0.1:8000/v1"
    assert local.api_key is None

    store.clear_tag(tag)
    with pytest.raises(TagUnassignedError, match=MODEL_TAG_LABELS[tag]):
        resolve_tag(store.tag_targets(), tag)


@pytest.mark.parametrize("tag", MODEL_TAGS)
def test_an_unassigned_tag_names_where_to_fix_it(store: ProviderConnectionStore, tag: str):
    store.clear_tag(tag)

    with pytest.raises(TagUnassignedError, match="Cerebro"):
        resolve_tag(store.tag_targets(), tag)


def test_an_unknown_tag_is_rejected_everywhere(store: ProviderConnectionStore):
    with pytest.raises(ValueError, match="jefe"):
        store.assign_tag("jefe", LOCAL_TARGET)
    with pytest.raises(ValueError, match="jefe"):
        store.clear_tag("jefe")
    with pytest.raises(ValueError, match="jefe"):
        resolve_tag(store.tag_targets(), "jefe")
    assert set(store.tag_targets()) == set(MODEL_TAGS)


def test_an_unknown_connection_or_an_empty_model_is_rejected(store: ProviderConnectionStore):
    created = _openrouter(store)
    store.clear_tag("peon")

    with pytest.raises(KeyError):
        store.assign_tag("peon", "pc_noexiste")
    with pytest.raises(ValueError, match="modelo"):
        store.assign_tag("peon", created["id"], model="   ")
    # Un intento rechazado no mueve la etiqueta de donde estaba.
    assert store.tag_targets()["peon"] is None


def test_a_connection_target_without_a_model_has_no_model_ref():
    """`connection:<id>` a secas resolvería al modelo por defecto en silencio;
    un destino de conexión siempre nombra su modelo."""
    with pytest.raises(ValueError, match="sin modelo"):
        _ = TagTarget(target="pc_1").model_ref


def test_metadata_without_a_local_tags_key_starts_every_tag_on_local(tmp_path: Path):
    """Una instalación nueva —o anterior a este branch— arranca entera en local.

    Sin esta semilla el Peón nace sin destino, y el Peón es `DEFAULT_TEAM_TAG`:
    la etiqueta con la que resuelve toda corrida que no eligió nivel. La
    primera corrida del Modo Work sería un 409 donde antes corría en local.
    """
    (tmp_path / "provider-connections.json").write_text(
        json.dumps({"version": 1, "connections": [], "migration_tombstones": [], "active_connection_id": None}),
        encoding="utf-8",
    )

    store = ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert store.tag_targets() == {tag: TagTarget(target=LOCAL_TARGET) for tag in MODEL_TAGS}
    assert resolve_tag(store.tag_targets(), DEFAULT_TEAM_TAG) == LOCAL_TARGET


def test_an_explicit_empty_local_list_is_not_the_same_as_a_missing_key(tmp_path: Path):
    """ "Nunca asignada" (clave ausente) siembra; "soltada a propósito" (lista
    vacía explícita) queda vacía. La semilla no puede pisar una decisión."""
    (tmp_path / "provider-connections.json").write_text(
        json.dumps(
            {
                "version": 1,
                "connections": [],
                "migration_tombstones": [],
                "active_connection_id": None,
                "local_tags": [],
            }
        ),
        encoding="utf-8",
    )

    store = ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert store.tag_targets() == dict.fromkeys(MODEL_TAGS)


def test_the_public_payload_carries_the_tags_and_never_a_secret(store: ProviderConnectionStore):
    created = store.create(
        provider="openrouter", label="or", base_url=None, default_model=None, api_key="or-secreta-123"
    )
    store.assign_tag("peon", created["id"], model="anthropic/claude-opus-5")

    listed = store.list()

    assert listed[0]["tags"] == {"peon": "anthropic/claude-opus-5"}
    assert "or-secreta-123" not in json.dumps(listed)
    assert "extra_body" not in listed[0]


# ─── El modo de cada puesto: Por defecto o Manual (vive en el host) ──────────
#
# Antes el modo vivía en el localStorage de cada navegador y un `useEffect` del
# panel reasignaba la etiqueta: abrir Agentes desde otro dispositivo pisaba lo
# elegido a mano, y "sigue a la nube" sólo pasaba con la pestaña abierta.


def test_a_fresh_store_is_in_default_mode_and_the_architect_follows_the_active_cloud(store: ProviderConnectionStore):
    assert store.tag_modes() == {"arquitecto": "default", "peon": "default"}
    assert store.tag_targets() == {tag: TagTarget(target=LOCAL_TARGET) for tag in MODEL_TAGS}

    connection = _openrouter(store)
    # Conectada pero no en uso: nadie eligió todavía que responda la nube.
    assert store.tag_targets()["arquitecto"] == TagTarget(target=LOCAL_TARGET)

    store.activate(connection["id"])

    # Nube arriba, local abajo: sin que ningún panel esté abierto.
    assert store.tag_targets()["arquitecto"] == TagTarget(target=connection["id"], model=connection["default_model"])
    assert store.tag_targets()["peon"] == TagTarget(target=LOCAL_TARGET)


def test_in_default_mode_losing_the_cloud_falls_back_to_local(store: ProviderConnectionStore):
    connection = _openrouter(store)
    store.activate(connection["id"])

    store.delete(connection["id"])

    assert store.tag_targets()["arquitecto"] == TagTarget(target=LOCAL_TARGET)
    assert resolve_tag(store.tag_targets(), "arquitecto") == LOCAL_TARGET


def test_assigning_by_hand_makes_the_slot_manual_and_it_stops_following(store: ProviderConnectionStore):
    first = _openrouter(store, "uno")
    second = _openrouter(store, "dos")
    store.assign_tag("arquitecto", first["id"], model="un/modelo")

    assert store.tag_modes() == {"arquitecto": "manual", "peon": "default"}
    store.activate(second["id"])

    # La nube en uso cambió, pero lo elegido a mano no se toca.
    assert store.tag_targets()["arquitecto"] == TagTarget(target=first["id"], model="un/modelo")


def test_going_manual_pins_what_default_was_resolving_to(store: ProviderConnectionStore):
    connection = _openrouter(store)
    store.activate(connection["id"])

    store.set_tag_mode("arquitecto", "manual")

    assert store.tag_modes()["arquitecto"] == "manual"
    assert store.tag_targets()["arquitecto"] == TagTarget(target=connection["id"], model=connection["default_model"])
    # Fijado: aunque esa conexión deje de ser la activa, el puesto no se mueve.
    other = _openrouter(store, "otra")
    store.activate(other["id"])
    assert store.tag_targets()["arquitecto"].target == connection["id"]


def test_going_back_to_default_follows_again_and_survives_a_restart(store: ProviderConnectionStore, tmp_path: Path):
    first = _openrouter(store, "uno")
    second = _openrouter(store, "dos")
    store.assign_tag("arquitecto", first["id"])
    store.activate(second["id"])

    store.set_tag_mode("arquitecto", "default")

    assert store.tag_targets()["arquitecto"].target == second["id"]
    reopened = ProviderConnectionStore(config_path=tmp_path / "host.json")
    assert reopened.tag_modes() == {"arquitecto": "default", "peon": "default"}
    assert reopened.tag_targets()["arquitecto"].target == second["id"]


def test_an_install_that_already_had_tags_keeps_them_as_manual(tmp_path: Path):
    """Un archivo anterior a los modos: lo asignado se respeta tal cual, no se
    convierte en "Por defecto" y se muda solo."""
    (tmp_path / "provider-connections.json").write_text(
        json.dumps(
            {
                "version": 1,
                "connections": [],
                "migration_tombstones": [],
                "active_connection_id": None,
                "local_tags": ["peon"],
            }
        ),
        encoding="utf-8",
    )

    store = ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert store.tag_modes() == {"arquitecto": "manual", "peon": "manual"}
    assert store.tag_targets() == {"arquitecto": None, "peon": TagTarget(target=LOCAL_TARGET)}


def test_an_unknown_mode_or_tag_is_rejected(store: ProviderConnectionStore):
    with pytest.raises(ValueError):
        store.set_tag_mode("arquitecto", "automatico")
    with pytest.raises(ValueError):
        store.set_tag_mode("sensei", "default")


def test_going_back_to_manual_restores_what_was_chosen_by_hand(store: ProviderConnectionStore, tmp_path: Path):
    """Manual → Por defecto → Manual: vuelve lo que la persona había elegido, no
    lo que "Por defecto" estuviera resolviendo en ese momento."""
    mine = _openrouter(store, "la-mia")
    active = _openrouter(store, "en-uso")
    store.assign_tag("arquitecto", mine["id"], model="mi/modelo")
    store.activate(active["id"])

    store.set_tag_mode("arquitecto", "default")
    assert store.tag_targets()["arquitecto"].target == active["id"]
    # Aunque el host se reinicie en el medio.
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    store.set_tag_mode("arquitecto", "manual")

    assert store.tag_targets()["arquitecto"] == TagTarget(target=mine["id"], model="mi/modelo")


def test_pinning_stamps_the_connection_like_any_other_assignment(store: ProviderConnectionStore):
    connection = _openrouter(store)
    store.activate(connection["id"])
    before = store.get(connection["id"]).updated_at

    store.set_tag_mode("arquitecto", "manual")

    assert store.get(connection["id"]).tags == {"arquitecto": connection["default_model"]}
    assert store.get(connection["id"]).updated_at >= before


def test_an_older_install_that_never_touched_the_tags_is_born_in_default(tmp_path: Path):
    """`_persist` escribe `local_tags` siempre, así que casi todo archivo anterior a
    los modos lo trae con la semilla (las dos en local). Eso no es "asignó a mano":
    es quien nunca tocó nada, y nace en "Por defecto"."""
    (tmp_path / "provider-connections.json").write_text(
        json.dumps(
            {
                "version": 1,
                "connections": [],
                "migration_tombstones": [],
                "active_connection_id": None,
                "local_tags": ["arquitecto", "peon"],
            }
        ),
        encoding="utf-8",
    )

    store = ProviderConnectionStore(config_path=tmp_path / "host.json")

    assert store.tag_modes() == {"arquitecto": "default", "peon": "default"}


# ── El esfuerzo de cada puesto ──


def test_cada_puesto_guarda_su_esfuerzo_y_sobrevive_a_un_reinicio(store: ProviderConnectionStore, tmp_path: Path):
    assert store.tag_efforts() == {"arquitecto": None, "peon": None}

    assert store.set_tag_effort("arquitecto", "high") == {"arquitecto": "high", "peon": None}
    store.set_tag_effort("peon", "low")
    reloaded = ProviderConnectionStore(config_path=tmp_path / "host.json")
    assert reloaded.tag_efforts() == {"arquitecto": "high", "peon": "low"}

    # Sin variante vuelve a Default: no se manda nada y el proveedor usa lo suyo.
    assert reloaded.set_tag_effort("peon", None) == {"arquitecto": "high", "peon": None}


def test_cambiar_el_modelo_de_un_puesto_le_borra_el_esfuerzo(store: ProviderConnectionStore):
    """El esfuerzo es de ESE modelo: el nuevo puede no tener esa variante, y un «Alto» heredado
    reaparecería solo el día que vuelva un modelo que sí la tiene."""
    connection = _openrouter(store)
    store.set_tag_effort("arquitecto", "high")
    store.set_tag_effort("peon", "low")

    store.assign_tag("arquitecto", connection["id"], model="otro/modelo")
    assert store.tag_efforts() == {"arquitecto": None, "peon": "low"}
    store.clear_tag("peon")
    assert store.tag_efforts() == {"arquitecto": None, "peon": None}


@pytest.mark.parametrize(
    ("tag", "variant"), [("sensei", "high"), ("peon", "ALTO"), ("peon", "x"), ("peon", "a b"), ("peon", "")]
)
def test_un_puesto_o_un_esfuerzo_que_no_existen_se_rechazan(store: ProviderConnectionStore, tag: str, variant: str):
    with pytest.raises(ValueError):
        store.set_tag_effort(tag, variant)


def test_un_archivo_con_esfuerzos_raros_no_rompe_el_arranque(tmp_path: Path):
    import json

    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    store.set_tag_effort("peon", "low")
    raw = json.loads(store.metadata_path.read_text(encoding="utf-8"))
    raw["tag_efforts"] = {"peon": 7, "arquitecto": "high", "sensei": "max"}
    store.metadata_path.write_text(json.dumps(raw), encoding="utf-8")

    assert ProviderConnectionStore(config_path=tmp_path / "host.json").tag_efforts() == {
        "arquitecto": "high",
        "peon": None,
    }
