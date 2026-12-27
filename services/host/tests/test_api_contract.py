"""Contrato de la API: ninguna ruta de lectura revienta con datos raros.

Schemathesis arma los pedidos a partir del OpenAPI del host y falla si alguno da un
5xx. GET, contra una app en proceso con datos en un directorio temporal: el resto
de los verbos corre comandos, escribe archivos o gasta nube, y no se tira a ciegas,
salvo los bots, que viven en la base temporal.
"""

from __future__ import annotations

import pytest

schemathesis = pytest.importorskip("schemathesis")

from hypothesis import HealthCheck, settings  # noqa: E402
from schemathesis.checks import not_a_server_error  # noqa: E402

from daimon_host.backends import StubBackend  # noqa: E402
from daimon_host.server import create_app  # noqa: E402

# Capturan la pantalla, manejan el navegador, no terminan nunca o generan audio. `memory/`
# contesta 5xx a propósito con misMEM apagado, que es como corre esta prueba.
_NOT_FUZZED = r"^/v1/(computer/|browser/|agent-kernel/events/stream|bots/.*/speech|local/bootstrap|memory/)"

# Lo único que se escribe a ciegas: vive en la base temporal y no sale de la máquina.
_WRITES = r"^/v1/bots(/|$)"


@pytest.fixture(scope="module")
def _isolated(tmp_path_factory):
    base = tmp_path_factory.mktemp("contrato")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("APPDATA", str(base))
        patch.setenv("DAIMON_DATA_DIR", str(base))
        patch.setenv("DAIMON_AUTH_DB", str(base / "auth.sqlite3"))
        patch.setenv("DAIMON_AGENT_KERNEL_DB", str(base / "kernel.db"))
        patch.setenv("DAIMON_BOTS_DB", str(base / "bots.db"))
        patch.setenv("DAIMON_SENSES_CONFIG", str(base / "senses.json"))
        patch.setenv("DAIMON_MISMEM_URL", "http://127.0.0.1:9")
        patch.setenv("DAIMON_REQUIRE_MISMEM", "0")
        patch.delenv("DAIMON_API_KEY", raising=False)
        yield create_app(local_backend=StubBackend())


@pytest.fixture(scope="module")
def _schema(_isolated):
    return schemathesis.openapi.from_asgi("/openapi.json", _isolated)


schema = schemathesis.pytest.from_fixture("_schema")


@schema.include(method="GET").exclude(path_regex=_NOT_FUZZED).parametrize()
@settings(max_examples=12, deadline=None, suppress_health_check=list(HealthCheck))
def test_una_ruta_de_lectura_no_da_error_de_servidor(case):
    case.call_and_validate(checks=[not_a_server_error])


@schema.include(path_regex=_WRITES).exclude(method="GET").parametrize()
@settings(max_examples=12, deadline=None, suppress_health_check=list(HealthCheck))
def test_escribir_en_bots_no_da_error_de_servidor(case):
    case.call_and_validate(checks=[not_a_server_error])
