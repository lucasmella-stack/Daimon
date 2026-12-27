"""Las partes de Daimon-O las dice el host, no un texto escrito a mano en la app.

El selector decía «Gemma 4 E2B conversa, GLM-OCR lee… y Qwen3-VL describe» siempre, aunque el
núcleo corriera con otros modelos (revisión del 21/11). Ahora `GET /v1/local-models` trae `parts`:
quién hace qué, con el nombre que sale del archivo que cada servidor tiene cargado.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.backends import code_engine, local_parts
from daimon_host.backends.local_parts import model_name_from_file, parts_of
from daimon_host.routes.local_models_routes import build_local_models_router


@pytest.fixture(autouse=True)
def _sin_recuerdos():
    """Lo que sirve cada servidor se recuerda un rato: entre tests se olvida."""
    local_parts.forget()
    yield
    local_parts.forget()


def _models(*entries: tuple[str, str]) -> dict:
    return {
        "data": [
            {
                "id": alias,
                "status": {
                    "value": "loaded",
                    "args": ["llama-server", "--model", f"/modelos/{file}", "--ctx-size", "8192"],
                },
            }
            for alias, file in entries
        ]
    }


NUCLEO = _models(
    ("daimon-charla", "gemma-4-E2B_q4_0-it.gguf"),
    ("daimon-ocr", "GLM-OCR-Q8_0.gguf"),
    ("daimon-vista", "Qwen3VL-2B-Instruct-Q4_K_M.gguf"),
)
LOCAL = SimpleNamespace(model_id="daimon-charla", base_url="http://nucleo.test/v1")
CAPTIONER = SimpleNamespace(base_url="http://nucleo.test", ocr_model="daimon-ocr", describe_model="daimon-vista")
ENGINE = SimpleNamespace(profile=SimpleNamespace(alias="mellum2.1", gguf="/modelos/Mellum2.1-Q4_K_M.gguf"))


def _fetch(listing: dict | None):
    calls: list[str] = []

    def fetch(url: str) -> dict:
        calls.append(url)
        if listing is None:
            raise OSError("caído")
        return listing

    fetch.calls = calls  # type: ignore[attr-defined]
    return fetch


def test_el_nombre_sale_del_archivo_sin_la_cuantizacion():
    assert model_name_from_file("gemma-4-E2B_q4_0-it.gguf") == "Gemma 4 E2B"
    assert model_name_from_file("/x/GLM-OCR-Q8_0.gguf") == "GLM-OCR"
    assert model_name_from_file("Qwen3VL-2B-Instruct-Q4_K_M.gguf") == "Qwen3-VL 2B"
    assert model_name_from_file("Mellum2.1-Q4_K_M.gguf") == "Mellum 2.1"
    assert model_name_from_file("gemma-4-E4B-it-Q4_K_M.gguf") == "Gemma 4 E4B"


def test_un_archivo_que_no_se_conoce_se_nombra_por_el_archivo_y_no_por_otro_modelo():
    assert model_name_from_file("Nanbeige4.2-3B-Q5_K_M.gguf") == "Nanbeige4.2 3B"
    assert model_name_from_file("modelo-raro.F16.gguf") == "modelo raro"


def test_las_partes_dicen_quien_conversa_quien_lee_quien_describe_y_quien_programa():
    assert parts_of(LOCAL, CAPTIONER, ENGINE, fetch=_fetch(NUCLEO)) == [
        {"role": "chat", "alias": "daimon-charla", "name": "Gemma 4 E2B"},
        {"role": "ocr", "alias": "daimon-ocr", "name": "GLM-OCR"},
        {"role": "describe", "alias": "daimon-vista", "name": "Qwen3-VL 2B"},
        {"role": "code", "alias": "mellum2.1", "name": "Mellum 2.1"},
    ]


def test_si_el_nucleo_corre_con_otro_modelo_se_nombra_ese():
    otro = _models(("daimon-charla", "gemma-4-E4B-it-Q4_K_M.gguf"), ("daimon-ocr", "GLM-OCR-Q8_0.gguf"))

    partes = parts_of(LOCAL, CAPTIONER, None, fetch=_fetch(otro))

    assert partes[0] == {"role": "chat", "alias": "daimon-charla", "name": "Gemma 4 E4B"}
    # El que describe está configurado pero el núcleo no lo sirve: no se inventa.
    assert [parte["role"] for parte in partes] == ["chat", "ocr"]


def test_un_servidor_de_un_solo_modelo_o_caido_no_tiene_partes():
    solo = {"data": [{"id": "gemma4-e4b", "object": "model"}]}
    assert (
        parts_of(SimpleNamespace(model_id="gemma4-e4b", base_url="http://uno.test/v1"), None, None, fetch=_fetch(solo))
        == []
    )
    assert parts_of(LOCAL, CAPTIONER, None, fetch=_fetch(None)) == []


def test_lo_que_sirve_cada_servidor_se_pregunta_una_vez_y_se_recuerda_un_rato():
    fetch = _fetch(NUCLEO)

    local_parts.served_files("http://nucleo.test/v1", fetch=fetch)
    local_parts.served_files("http://nucleo.test", fetch=fetch)

    assert fetch.calls == ["http://nucleo.test/v1/models"]


def test_la_lista_de_modelos_locales_trae_las_partes(monkeypatch):
    monkeypatch.setattr(code_engine, "_ENGINE", ENGINE)
    monkeypatch.setattr(local_parts, "_get_json", _fetch(NUCLEO))
    app = FastAPI()
    app.include_router(build_local_models_router(SimpleNamespace(local=LOCAL, vision_captioner=CAPTIONER)))

    listing = TestClient(app).get("/v1/local-models").json()

    assert [parte["name"] for parte in listing["parts"]] == ["Gemma 4 E2B", "GLM-OCR", "Qwen3-VL 2B", "Mellum 2.1"]
    assert listing["code_model"] == "mellum2.1"


def test_el_estado_del_equipo_local_nombra_a_daimon_o():
    from daimon_host.backends.local_team import LocalTeamBackend

    helper = SimpleNamespace(model_id="otro-auxiliar")
    assert (
        LocalTeamBackend(SimpleNamespace(model_id="daimon-charla"), helper).status_line()
        == "Daimon-O (daimon-charla + otro-auxiliar)"
    )
    assert (
        LocalTeamBackend(SimpleNamespace(model_id="gemma4-e4b"), helper).status_line()
        == "Daimon (gemma4-e4b + otro-auxiliar)"
    )
