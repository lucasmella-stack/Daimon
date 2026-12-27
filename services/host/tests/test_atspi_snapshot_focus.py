"""El ayudante de AT-SPI encuentra el foco aunque la ventana tenga más controles de los que lista.

Revisión final: el recorrido cortaba a los 70 controles antes de mirar el foco; un login debajo
de un menú largo daba `focused: None` y la guarda de contraseñas no veía el campo.
"""

from __future__ import annotations

import io
import json
import runpy
import sys
import types
from contextlib import redirect_stdout
from pathlib import Path

HELPER = Path(__file__).resolve().parents[1] / "daimon_host" / "helpers" / "atspi_snapshot.py"


class _States:
    def __init__(self, *states):
        self.states = set(states)

    def contains(self, state):
        return state in self.states


class _Node:
    def __init__(self, role, name="", children=(), states=("SHOWING",)):
        self.role, self.name, self.children, self.states = role, name, list(children), states

    def get_role(self):
        return self.role

    def get_role_name(self):
        return self.role.lower().replace("_", " ")

    def get_name(self):
        return self.name

    def get_state_set(self):
        return _States(*self.states)

    def get_extents(self, _coord):
        return types.SimpleNamespace(x=0, y=0, width=10, height=10)

    def get_child_count(self):
        return len(self.children)

    def get_child_at_index(self, k):
        return self.children[k]


def _fake_gi(desktop):
    atspi = types.SimpleNamespace(
        Role=types.SimpleNamespace(
            **{
                r: r
                for r in [
                    "PUSH_BUTTON",
                    "TOGGLE_BUTTON",
                    "ENTRY",
                    "TEXT",
                    "PASSWORD_TEXT",
                    "LINK",
                    "MENU_ITEM",
                    "CHECK_BOX",
                    "RADIO_BUTTON",
                    "PAGE_TAB",
                    "COMBO_BOX",
                    "LIST_ITEM",
                ]
            }
        ),
        StateType=types.SimpleNamespace(ACTIVE="ACTIVE", FOCUSED="FOCUSED", SHOWING="SHOWING"),
        CoordType=types.SimpleNamespace(SCREEN="SCREEN"),
        get_desktop=lambda _i: desktop,
    )
    gi = types.ModuleType("gi")
    gi.require_version = lambda *_a: None
    repo = types.ModuleType("gi.repository")
    repo.Atspi = atspi
    gi.repository = repo
    return {"gi": gi, "gi.repository": repo}


def test_el_foco_se_encuentra_más_allá_de_los_controles_listados(monkeypatch):
    buttons = [_Node("PUSH_BUTTON", f"Opción {n}") for n in range(80)]
    password = _Node("PASSWORD_TEXT", "Contraseña", states=("SHOWING", "FOCUSED"))
    window = _Node("FRAME", "Login", [*buttons, password], states=("ACTIVE",))
    desktop = _Node("DESKTOP", children=[_Node("APPLICATION", "navegador", [window])])
    for name, module in _fake_gi(desktop).items():
        monkeypatch.setitem(sys.modules, name, module)
    monkeypatch.setattr(sys, "argv", [str(HELPER)])

    out = io.StringIO()
    with redirect_stdout(out):
        runpy.run_path(str(HELPER), run_name="__main__")
    data = json.loads(out.getvalue())

    assert len(data["elements"]) == 70
    assert data["focused"]["type"] == "password text"
