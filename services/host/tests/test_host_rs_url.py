"""La URL de host-rs tiene una sola fuente.

El puerto estaba escrito a mano en cinco archivos con el valor 8080 — el
default histórico del binario de Rust — mientras que `scripts/daimon` levanta
host-rs en 8180. Cualquier código que no pasara por el script hablaba con un
puerto vacío, y como los errores de este canal se tragan para no romper el
chat, la inyección de conocimiento y el merge de correcciones fallaban en
silencio.
"""

from __future__ import annotations

from pathlib import Path

from daimon_host.http_client import DEFAULT_HOST_RS_PORT, DEFAULT_HOST_RS_URL, host_rs_url

REPO = Path(__file__).resolve().parents[3]


def test_el_default_apunta_al_puerto_donde_el_stack_levanta_host_rs():
    daimon = (REPO / "scripts" / "daimon").read_text(encoding="utf-8")
    assert f"DAIMON_HOST_PORT {DEFAULT_HOST_RS_PORT}" in daimon
    assert DEFAULT_HOST_RS_URL.endswith(str(DEFAULT_HOST_RS_PORT))


def test_la_variable_de_entorno_manda_y_se_le_saca_la_barra_final(monkeypatch):
    monkeypatch.setenv("DAIMON_HOST_RS_URL", "http://otro-host:9999/")
    assert host_rs_url() == "http://otro-host:9999"
    monkeypatch.delenv("DAIMON_HOST_RS_URL")
    assert host_rs_url() == DEFAULT_HOST_RS_URL


def test_nadie_vuelve_a_escribir_el_puerto_a_mano():
    """Un literal nuevo con el puerto viejo vuelve a romper el canal en silencio."""
    offenders = []
    for path in (REPO / "services" / "host").rglob("*.py"):
        if "test" in path.name or ".venv" in path.parts:
            continue
        if "127.0.0.1:8080" in path.read_text(encoding="utf-8"):
            offenders.append(str(path.relative_to(REPO)))
    assert offenders == [], f"usar http_client.host_rs_url() en vez del literal: {offenders}"


def test_el_shell_apunta_al_mismo_puerto_que_el_stack():
    """El shell entra por host-rs. Su tabla de puertos y la plantilla de entorno
    decían 8080 —el default histórico del binario de Rust—, así que una
    instalación nueva, sin .env.local, hablaba con un puerto vacío.
    """
    endpoints = (REPO / "apps" / "shell" / "src" / "voice" / "endpoints.ts").read_text(encoding="utf-8")
    assert f"host: {DEFAULT_HOST_RS_PORT}" in endpoints

    example = (REPO / "apps" / "shell" / ".env.example").read_text(encoding="utf-8")
    assert f"VITE_HOST_URL=http://127.0.0.1:{DEFAULT_HOST_RS_PORT}" in example
    assert "127.0.0.1:8080" not in example


def test_ningun_fuente_del_shell_vuelve_a_clavar_el_puerto():
    """auth.ts es la excepción documentada: un deploy remoto usa el puerto estándar."""
    shell = REPO / "apps" / "shell" / "src"
    permitidos = {"app/auth.ts"}
    offenders = []
    for path in shell.rglob("*.ts*"):
        rel = str(path.relative_to(shell))
        if ".test." in path.name or rel in permitidos:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for line in text.splitlines():
            if ("localhost:8080" in line or "127.0.0.1:8080" in line) and not line.lstrip().startswith(
                ("//", "*", "/*")
            ):
                offenders.append(f"{rel}: {line.strip()[:60]}")
    assert offenders == [], f"usar PORTS.host en vez del literal: {offenders}"
