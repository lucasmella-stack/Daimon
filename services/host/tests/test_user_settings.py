"""Los Ajustes compartidos por el escritorio y el teléfono."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.user_settings import UserSettingsStore, build_user_settings_router


def _client(tmp_path: Path) -> tuple[TestClient, Path]:
    path = tmp_path / "user-settings.json"
    app = FastAPI()
    app.include_router(build_user_settings_router(UserSettingsStore(path)))
    return TestClient(app), path


def test_sin_guardar_esta_vacio_y_lo_guardado_se_mezcla(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    assert client.get("/v1/settings").json() == {"settings": {}, "updated_at": None}
    client.patch("/v1/settings", json={"settings": {"daimonName": "Bardon", "uiHue": 268}})
    res = client.patch("/v1/settings", json={"settings": {"proactiveEnabled": True}})
    body = res.json()
    assert body["settings"] == {"daimonName": "Bardon", "uiHue": 268, "proactiveEnabled": True}
    assert body["updated_at"]
    assert client.get("/v1/settings").json()["settings"]["daimonName"] == "Bardon"


def test_lo_que_es_de_cada_aparato_no_entra(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    body = client.patch(
        "/v1/settings", json={"settings": {"fontScale": 120, "apiKeys": {"x": "sk-1"}, "eyeStyle": "daimon"}}
    ).json()
    assert body["settings"] == {"eyeStyle": "daimon"}


def test_un_valor_de_otro_tipo_no_se_guarda_ni_a_medias(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    client.patch("/v1/settings", json={"settings": {"daimonName": "Bardon"}})
    res = client.patch("/v1/settings", json={"settings": {"daimonName": "Otro", "proactiveInterval": "mucho"}})
    assert res.status_code == 422
    # Un booleano no vale como número.
    assert client.patch("/v1/settings", json={"settings": {"nightStartHour": True}}).status_code == 422
    assert client.get("/v1/settings").json()["settings"] == {"daimonName": "Bardon"}


def test_tope_de_tamano(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)
    huge = {"daimonPersonality": "x" * (300 * 1024)}
    assert client.patch("/v1/settings", json={"settings": huge}).status_code == 422


def test_un_archivo_roto_no_se_pisa(tmp_path: Path) -> None:
    client, path = _client(tmp_path)
    path.write_text("{no es json", encoding="utf-8")
    assert client.get("/v1/settings").status_code == 409
    assert client.patch("/v1/settings", json={"settings": {"daimonName": "x"}}).status_code == 409
    assert path.read_text(encoding="utf-8") == "{no es json"
