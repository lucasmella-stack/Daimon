"""Los orígenes de la WebView de escritorio, iguales en los dos hosts.

host-rs (`services/host-rs/src/auth.rs::local_browser_origin`) y el host de Python
(`services/host/daimon_host/origins.py::ALLOWED_ORIGINS`) tienen cada uno su lista. Si un
origen está en una sola, los fetch al otro caen por CORS con el backend sano: ya pasó en Linux
con `tauri://localhost`. En Windows, Tauri 2 sirve la app desde `http://tauri.localhost`
(WebView2 no acepta esquemas propios), así que ese origen tiene que estar en las dos.
"""

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
AUTH_RS = REPO / "services/host-rs/src/auth.rs"
ORIGINS_PY = REPO / "services/host/daimon_host/origins.py"

# El origen de la app instalada en cada sistema de escritorio.
WINDOWS_ORIGIN = "http://tauri.localhost"
LINUX_ORIGIN = "tauri://localhost"


def rust_origins() -> set[str]:
    text = AUTH_RS.read_text(encoding="utf-8")
    body = re.search(r"fn local_browser_origin\(.*?\{(.*?)\n\}", text, re.S)
    assert body, "no se encontró local_browser_origin en auth.rs"
    array = re.search(r"const EXACT: \[&str; \d+\] = \[(.*?)\];", body.group(1), re.S)
    assert array, "local_browser_origin ya no tiene su lista EXACT"
    # Fuera los comentarios de línea (no se corta en "//": las URLs lo llevan).
    lines = [line for line in array.group(1).splitlines() if not line.strip().startswith("//")]
    return set(re.findall(r'"([^"]+)"', "\n".join(lines)))


def python_origins() -> set[str]:
    text = ORIGINS_PY.read_text(encoding="utf-8")
    array = re.search(r"^ALLOWED_ORIGINS = \[(.*?)^\]", text, re.S | re.M)
    assert array, "no se encontró ALLOWED_ORIGINS en origins.py"
    lines = [line.split("#", 1)[0] for line in array.group(1).splitlines()]
    return set(re.findall(r'"([^"]+)"', "\n".join(lines)))


def test_both_hosts_trust_the_same_webview_origins():
    rust, python = rust_origins(), python_origins()
    assert rust == python, f"sólo en auth.rs: {rust - python}; sólo en origins.py: {python - rust}"


def test_the_installed_app_origin_of_each_desktop_is_trusted_by_both():
    for origins in (rust_origins(), python_origins()):
        assert WINDOWS_ORIGIN in origins
        assert LINUX_ORIGIN in origins
