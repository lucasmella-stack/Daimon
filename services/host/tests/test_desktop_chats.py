"""La copia de las charlas del escritorio: se guarda tal cual, no se pisa con una vieja y no sale por el teléfono."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.chats.desktop import DesktopChatStore, build_desktop_chats_router
from daimon_host.chats.store import ChatStore
from daimon_host.phone.door import allowed

URL = "/v1/desktop-chats"


@pytest.fixture
def client(tmp_path):
    app = FastAPI()
    app.include_router(build_desktop_chats_router(DesktopChatStore(tmp_path / "chats.db")))
    return TestClient(app)


def chat(chat_id: str = "a", updated: int = 10, text: str = "¿Qué hago hoy?") -> dict:
    return {
        "id": chat_id,
        "title": text,
        "createdAt": 1,
        "updatedAt": updated,
        "pinned": True,
        "icon": "code",
        "messages": [{"role": "user", "content": text, "private": True}],
    }


def test_vuelve_igual_a_como_se_guardo(client):
    assert client.put(f"{URL}/a", json=chat()).status_code == 200
    assert client.get(URL).json() == {"chats": [chat()]}
    assert client.get(f"{URL}/index").json() == {"updated": {"a": 10}}


def test_una_copia_vieja_no_pisa_a_la_nueva(client):
    client.put(f"{URL}/a", json=chat(updated=20, text="nueva"))
    client.put(f"{URL}/a", json=chat(updated=10, text="vieja"))
    assert client.get(URL).json()["chats"][0]["title"] == "nueva"


def test_borrada_no_vuelve(client):
    client.put(f"{URL}/a", json=chat())
    client.delete(f"{URL}/a")
    assert client.delete(f"{URL}/a").status_code == 200
    assert client.get(URL).json() == {"chats": []}


@pytest.mark.parametrize("roto", [{"id": "otra"}, {"updatedAt": "ayer"}, {"updatedAt": True}, {"messages": None}])
def test_una_charla_rota_se_rechaza(client, roto):
    assert client.put(f"{URL}/a", json=chat() | roto).status_code == 422
    assert client.get(URL).json() == {"chats": []}


def test_convive_con_las_del_telefono_sin_mezclarse(tmp_path):
    path = tmp_path / "chats.db"
    phone, desktop = ChatStore(path), DesktopChatStore(path)
    phone.create_chat()
    desktop.save("a", 1, "{}")
    assert len(phone.list_chats()) == 1 and desktop.index() == {"a": 1}


@pytest.mark.parametrize("path", [URL, f"{URL}/index", f"{URL}/a"])
def test_el_telefono_no_llega_a_las_del_escritorio(path):
    assert not allowed("GET", path)
