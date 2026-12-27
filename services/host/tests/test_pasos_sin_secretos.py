"""Los pasos de una tarea no guardan secretos: van a la base y los sirve `GET /runs/{id}`.

El agente corre `cat .env` o `env` como cualquier otro comando, y la salida quedaba tal cual en
`agent-kernel.db` (revisión del 21/11). Lo que se tapa es lo que ve la persona; al modelo le sigue
llegando el resultado entero, que es con lo que trabaja.
"""

from __future__ import annotations

import time

import pytest

from daimon_host.agent_kernel import progress
from daimon_host.agents import redact
from daimon_host.agents.step_text import trace_entry

HIDDEN = redact.HIDDEN


@pytest.mark.parametrize(
    "secret",
    [
        "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789",
        "sk-ant-api03-AbCdEfGhIjKlMnOp_QrStUvWx-0123456789",
        "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        "github_pat_11ABCDEFG0abcdefghijkl_MNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEF",
        "xoxb-1234567890-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx",
        "AKIAIOSFODNN7EXAMPLE",
        "AIzaSyA-1234567890abcdefghijklmnopqrstuvw",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ],
)
def test_una_clave_con_formato_conocido_se_tapa(secret):
    text = redact.redact(f"la clave es {secret} y nada más")

    assert secret not in text
    assert text == f"la clave es {HIDDEN} y nada más"


def test_una_asignacion_con_nombre_de_secreto_conserva_el_nombre_y_tapa_el_valor():
    text = redact.redact("DEEPSEEK_API_KEY=a1b2c3d4e5f6a7b8\nPORT=8082\npassword: 'hunter2hunter2'")

    assert "a1b2c3d4e5f6a7b8" not in text
    assert "hunter2hunter2" not in text
    assert f"DEEPSEEK_API_KEY={HIDDEN}" in text
    assert "PORT=8082" in text


def test_el_encabezado_de_autorizacion_y_la_url_con_clave_se_tapan():
    text = redact.redact("curl -H 'Authorization: Bearer abc123def456ghi789' https://lucas:s3cr3tpass@example.com/x")

    assert "abc123def456ghi789" not in text
    assert "s3cr3tpass" not in text
    assert "example.com/x" in text


def test_una_clave_privada_se_tapa_entera():
    key = (
        "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAEbm9uZQ==\n-----END OPENSSH PRIVATE KEY-----"
    )

    text = redact.redact(f"antes\n{key}\ndespués")

    assert "b3BlbnNzaC1rZXktdjEAAAAA" not in text
    assert text == f"antes\n{HIDDEN}\ndespués"


def test_el_valor_de_un_secreto_del_entorno_del_host_se_tapa_aunque_no_tenga_formato(monkeypatch):
    monkeypatch.setenv("MI_SERVICIO_API_KEY", "valorsinformatoreconocible")
    redact.forget_environment()

    assert redact.redact("echo valorsinformatoreconocible") == f"echo {HIDDEN}"


# Lo que NO es un secreto se deja: un diff con `token = leer_token()` tapado no se puede leer.
@pytest.mark.parametrize(
    "text",
    [
        "token = leer_token()",
        "api_key = os.environ.get('DEEPSEEK_API_KEY')",
        "max_tokens = 4096",
        "password = input('clave: ')",
        "git log --oneline -5",
        "commit 84268b38a1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6",
        "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        "exit=0\n3794 passed in 41.20s",
    ],
)
def test_el_codigo_y_la_salida_comunes_quedan_como_estan(text):
    assert redact.redact(text) == text


def test_el_paso_de_un_comando_se_guarda_sin_la_clave_en_el_comando_ni_en_la_salida():
    secret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789"
    entry = trace_entry("run_command", {"command": f"export OPENAI_API_KEY={secret}"}, f"exit=0\n{secret}")

    progress.record("tarea-secreta", entry)
    try:
        saved = progress.steps("tarea-secreta")[0]
    finally:
        progress.clear("tarea-secreta")

    assert secret not in str(saved)
    assert saved["ok"] is True
    assert saved["tool"] == "run_command"


def test_lo_que_escribe_o_edita_en_un_archivo_se_guarda_sin_la_clave():
    secret = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
    entry = trace_entry("file_write", {"path": ".env", "content": f"GITHUB_TOKEN={secret}\n"}, "ok")

    progress.record("tarea-env", entry)
    try:
        saved = progress.steps("tarea-env")[0]
    finally:
        progress.clear("tarea-env")

    assert secret not in str(saved)
    assert saved["detail"] == ".env"


def test_el_paso_en_curso_tampoco_muestra_la_clave():
    secret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789"

    progress.report("tarea-en-curso", f"Corriendo curl -H 'x-api-key: {secret}'")
    try:
        shown = progress.get("tarea-en-curso")
    finally:
        progress.clear("tarea-en-curso")

    assert shown is not None and secret not in shown["text"]


def test_una_clave_que_cae_justo_en_el_corte_de_la_salida_no_queda_a_medias():
    secret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123456789"
    # La salida se corta a los 1500: la clave empieza 10 antes del corte.
    entry = trace_entry("run_command", {"command": "cat .env"}, "exit=0\n" + "x" * 1482 + " " + secret)

    assert "sk-proj" not in entry["output"]


def test_una_direccion_pegada_a_un_texto_largo_tambien_se_tapa():
    assert "s3cr3tpass" not in redact.redact("b" * 60 + "https://lucas:s3cr3tpass@example.com")


def test_varios_secretos_en_un_renglon_se_tapan_todos():
    text = redact.redact("A_TOKEN=abc12345678 mi-api-key-vieja: 'zzz99999999' x_secret_y = (nada) password=corta1")

    assert text == f"A_TOKEN={HIDDEN} mi-api-key-vieja: '{HIDDEN}' x_secret_y = (nada) password=corta1"


# 25/12: un base64 en la salida de un comando dejaba al host trabado medio minuto. Con el doble de
# texto tardaba cuatro veces más; ahora son milisegundos, y el límite deja margen para una máquina cargada.
@pytest.mark.parametrize("piece", ["x", "token", "token=", "a."])
def test_un_texto_largo_sin_espacios_no_traba_el_host(piece):
    text = (piece * progress.MAX_OUTPUT_CHARS)[:6_000] + "("

    started = time.perf_counter()
    redact.redact(text)

    assert time.perf_counter() - started < 0.1
