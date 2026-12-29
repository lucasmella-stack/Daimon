"""Tests del lanzador `scripts/daimon`.

Existen porque el lanzador hardcodeaba los puertos de los hosts mientras
`setup-workbench.py` los elige libres y los escribe en `services/host/.env`.
En una máquina donde el 8180 estaba ocupado, el setup dejó
`DAIMON_HOST_PORT=8080` y el lanzador seguía mirando el 8180: `status`
reportaba host-rs "caído" con host-rs vivo, y `up` arrancaba un segundo
host-rs que moría al chocar contra el primero.

Es el patrón de la sección 0 del CONTRIBUTING: no era un error de lógica,
era un "caído" mentiroso. La verdad de qué puerto usa cada host la tiene el
`.env`, y este test la fija ahí.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path

import pytest

from daimon_aislado import entorno_aislado, verificar_aislado

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = ROOT / "scripts" / "daimon"


@pytest.fixture()
def repo_falso(tmp_path: Path) -> Path:
    """Un repo mínimo con el lanzador y un `.env`, para no tocar el real."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(LAUNCHER, tmp_path / "scripts" / "daimon")
    (tmp_path / "services" / "host").mkdir(parents=True)
    return tmp_path


def _env_con(repo: Path, contenido: str) -> None:
    (repo / "services" / "host" / ".env").write_text(contenido, encoding="utf-8")


def _aislar(repo: Path, env: dict[str, str]) -> None:
    """Falla antes de correr `scripts/daimon` si el entorno podría tocar los servicios reales."""
    verificar_aislado(env, repo)


def _status(repo: Path, extra_env: dict[str, str] | None = None) -> str:
    """`status` es de solo lectura: no arranca ni mata nada.

    `bash` se resuelve por ruta absoluta porque algunos tests restringen el
    `PATH` para simular que `nvidia-smi` no existe.
    """
    env = entorno_aislado(repo)
    if extra_env:
        env.update(extra_env)
    _aislar(repo, env)
    hecho = subprocess.run(
        [shutil.which("bash") or "bash", str(repo / "scripts" / "daimon"), "status"],
        capture_output=True,
        text=True,
        timeout=60,
        # Sin heredar puertos ni claves de la sesión que corre el test.
        env=env,
    )
    return hecho.stdout + hecho.stderr


def _host_rs(repo: Path, *, binario: float | None, fuentes: dict[str, float]) -> None:
    """Un host-rs de mentira: el binario y sus archivos, cada uno con su hora de modificación."""
    base = repo / "services" / "host-rs"
    for nombre, hora in fuentes.items():
        archivo = base / nombre
        archivo.parent.mkdir(parents=True, exist_ok=True)
        archivo.write_text("// prueba\n", encoding="utf-8")
        os.utime(archivo, (hora, hora))
    if binario is not None:
        ejecutable = base / "target" / "release" / "host-rs"
        ejecutable.parent.mkdir(parents=True, exist_ok=True)
        ejecutable.write_text("", encoding="utf-8")
        os.utime(ejecutable, (binario, binario))


AVISO_HOST_RS = "host-rs: el binario es más viejo que su código"


def test_avisa_si_el_binario_de_host_rs_es_mas_viejo_que_su_codigo(repo_falso: Path) -> None:
    """`up` no recompila: con el binario viejo arrancaba el viejo y la ruta nueva faltaba sin aviso."""
    ahora = time.time()
    _host_rs(repo_falso, binario=ahora - 3600, fuentes={"src/main.rs": ahora - 7200, "crates/x/src/lib.rs": ahora})
    salida = _status(repo_falso)
    assert AVISO_HOST_RS in salida and "crates/x/src/lib.rs" in salida
    assert "cargo build --release" in salida


def test_con_el_binario_al_dia_no_avisa(repo_falso: Path) -> None:
    ahora = time.time()
    _host_rs(repo_falso, binario=ahora, fuentes={"src/main.rs": ahora - 60, "Cargo.toml": ahora - 60})
    assert AVISO_HOST_RS not in _status(repo_falso)


def test_un_cambio_que_no_es_codigo_o_que_esta_en_target_no_cuenta(repo_falso: Path) -> None:
    # Los módulos (spore.toml) se leen al arrancar, no se compilan; y `target/` es lo que genera cargo.
    ahora = time.time()
    _host_rs(
        repo_falso,
        binario=ahora - 3600,
        fuentes={"src/main.rs": ahora - 7200, "spores/public/uv/spore.toml": ahora, "target/release/build/x.rs": ahora},
    )
    assert AVISO_HOST_RS not in _status(repo_falso)


def test_un_cambio_de_dependencias_tambien_avisa(repo_falso: Path) -> None:
    ahora = time.time()
    _host_rs(repo_falso, binario=ahora - 3600, fuentes={"src/main.rs": ahora - 7200, "Cargo.lock": ahora})
    assert AVISO_HOST_RS in _status(repo_falso)


def test_sin_binario_no_avisa_de_uno_viejo(repo_falso: Path) -> None:
    _host_rs(repo_falso, binario=None, fuentes={"src/main.rs": time.time()})
    assert AVISO_HOST_RS not in _status(repo_falso)


def test_los_hosts_usan_el_puerto_que_dice_el_env(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_HOST_PORT=8080\nDAIMON_HOST_PYTHON_PORT=8083\n")

    salida = _status(repo_falso)

    assert ":8080" in salida, "host-rs debe mirar el puerto del .env, no el default"
    assert ":8083" in salida, "host-python debe mirar el puerto del .env, no el default"
    assert ":8180" not in salida, "el 8180 es el default; el .env manda sobre él"


def test_sin_env_valen_los_defaults(repo_falso: Path) -> None:
    # Un clon recién bajado todavía no corrió setup-workbench.py.
    salida = _status(repo_falso)

    # Los defaults se leen con port_of, sin levantar nada: `status` probaría el 8082 real de Lucas.
    assert _default_de_puerto(repo_falso, "hostrs") == "8180"
    assert _default_de_puerto(repo_falso, "host") == "8082"


def test_el_env_no_se_ejecuta_como_codigo(repo_falso: Path) -> None:
    # El .env se genera con permisos 0600 y pares KEY=VALUE, pero leerlo con
    # `source` convierte cualquier línea en código del lanzador. El puerto se
    # extrae, no se evalúa.
    _env_con(repo_falso, "DAIMON_HOST_PORT=8080\nDAIMON_API_KEY=$(touch /tmp/daimon-rce)\n")
    centinela = Path("/tmp/daimon-rce")
    centinela.unlink(missing_ok=True)

    _status(repo_falso)

    assert not centinela.exists(), "el .env se leyó como código, no como datos"


# --- Task 5 (marvin-piper): script de voz persistido -------------------------
#
# `DAIMON_VOICE_SCRIPT` decidía qué entry de package.json arranca la voz
# (`voice:serve`, XTTS en GPU, o `voice:serve:cpu`), pero SOLO se leía del
# entorno del proceso (`${DAIMON_VOICE_SCRIPT:-voice:serve}`): no había forma
# de dejarlo elegido sin anteponer la variable a cada `daimon up` a mano. Igual
# que `DAIMON_LLAMA_BIN` en `.daimon-runtime/local-model.env` (sourceado por
# `scripts/start-llm.sh`), ahora `.daimon-runtime/voice.env` persiste la
# elección; `cmd_status` la imprime para que quede a la vista (una sola fuente
# de verdad, CONTRIBUTING §2⑤) sin necesitar arrancar nada.


def test_script_de_voz_default_sin_config(repo_falso: Path) -> None:
    salida = _status(repo_falso)
    assert "script de voz: voice:serve" in salida
    assert "voice:serve:cpu" not in salida


def test_script_de_voz_usa_el_config_persistido(repo_falso: Path) -> None:
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "voice.env").write_text(
        "DAIMON_VOICE_SCRIPT=voice:serve:cpu\n", encoding="utf-8"
    )

    salida = _status(repo_falso)

    assert "script de voz: voice:serve:cpu" in salida


def test_script_de_voz_env_explicito_gana_al_config(repo_falso: Path) -> None:
    # Igual que cualquier `${VAR:-default}`: setearla a mano en el proceso que
    # llama sigue pisando lo persistido, para no romper `DAIMON_VOICE_SCRIPT=x
    # bash scripts/daimon up` (documentado en la guía).
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "voice.env").write_text(
        "DAIMON_VOICE_SCRIPT=voice:serve:cpu\n", encoding="utf-8"
    )

    env_voz = entorno_aislado(repo_falso, DAIMON_VOICE_SCRIPT="voice:serve:custom")
    _aislar(repo_falso, env_voz)
    hecho = subprocess.run(
        ["bash", str(repo_falso / "scripts" / "daimon"), "status"],
        capture_output=True,
        text=True,
        timeout=60,
        env=env_voz,
    )
    salida = hecho.stdout + hecho.stderr

    assert "script de voz: voice:serve:custom" in salida


# --- P1-10: el servicio `rag` no hereda el .env completo del host -----------
#
# El .env trae DAIMON_API_KEY y claves cloud que el proceso de MonkeyGrab no
# necesita. El lanzador lo sourceaba entero (`set -a && . .env`) y se las
# regalaba a un tercer repo. Ahora solo entran las claves que el headless lee
# (MONKEYGRAB_*/OLLAMA_*/RAG_* y modelo) y los secretos se limpian antes del
# exec. Test estático: `up` arrancaría procesos de verdad.


def _bloque_rag() -> str:
    texto = LAUNCHER.read_text(encoding="utf-8")
    inicio = texto.index("start_one()")
    return texto[inicio:].split("\n    rag)", 1)[1].split("\n    voice)", 1)[0]


def test_rag_no_sourcea_el_env_del_host() -> None:
    codigo = "\n".join(
        linea
        for linea in _bloque_rag().splitlines()
        if not linea.lstrip().startswith("#")
    )

    assert '. "$REPO/services/host/.env"' not in codigo
    assert ". ./.env" not in codigo
    assert "source " not in codigo, "el bloque rag lee el .env como datos, no lo ejecuta"
    assert "set -a" not in codigo


def test_rag_solo_pasa_claves_del_headless_y_limpia_secretos() -> None:
    bloque = _bloque_rag()

    assert "MONKEYGRAB_HEADLESS_TOKEN" in bloque
    assert "MONKEYGRAB_OPENAI_BASE_URL" in bloque
    assert "unset DAIMON_API_KEY" in bloque
    for secreta in (
        "DAIMON_CLOUD_API_KEY",
        "OPENROUTER_API_KEY",
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
    ):
        assert secreta in bloque, f"{secreta} debe limpiarse antes de arrancar rag"


def test_el_env_rag_foo_no_se_ejecuta(repo_falso: Path) -> None:
    # Espejo del test DAIMON_API_KEY: rag_scoped_env lee el .env como datos
    # (grep + env_value), nunca con source/eval. Una sustitucion de comando
    # en una clave RAG_* no debe ejecutarse al hacer `status`.
    _env_con(repo_falso, "DAIMON_HOST_PORT=8080\nRAG_FOO=$(touch /tmp/sentinel)\n")
    centinela = Path("/tmp/sentinel")
    centinela.unlink(missing_ok=True)

    _status(repo_falso)

    assert not centinela.exists(), "el .env se leyo como codigo, no como datos"


def test_rag_scoped_env_allowlista_usar_reranker() -> None:
    # 8 GB: USAR_RERANKER=False va en el .env y el lanzador lo pasa al
    # headless (que ignora settings.json). Si sale de la allowlist, el
    # operador vuelve al OOM silencioso.
    texto = LAUNCHER.read_text(encoding="utf-8")
    inicio = texto.index("rag_scoped_env()")
    cuerpo = texto[inicio:].split("\n}\n", 1)[0]
    assert "USAR_*=*" in cuerpo, "rag_scoped_env debe pasar los flags USAR_* del pipeline"
    # RERANKER_DEVICE (8 GB CPU lever) y los ajustes de lote y longitud del reranker.
    assert "RERANKER_*=*" in cuerpo, "rag_scoped_env debe pasar los RERANKER_* (dispositivo, lote, longitud)"
    # Con el modelo de chat en la GPU, MinerU sólo indexa en CPU (en GPU, CUDA OOM
    # con PDFs de fórmulas): el .env tiene que poder fijarlo en el perfil standard.
    assert "MINERU_DEVICE_MODE=*" in cuerpo, "rag_scoped_env debe pasar MINERU_DEVICE_MODE"


def test_rag_scoped_env_exporta_claves_con_sangria(repo_falso: Path) -> None:
    # Issue 182: el grep de rag_scoped_env acepta líneas con espacios
    # iniciales (`^[[:space:]]*KEY=`), así que el grep y env_value sí las leen,
    # pero el case comparaba la línea cruda: ` MONKEYGRAB_PROFILE=lite`
    # (indented key) no entraba en la allowlist y no se exportaba, así que
    # el headless arrancaba con otro perfil sin avisar. La línea del .env
    # va sangrada a propósito: editor que alinea o copia/pega con espacios.
    _env_con(repo_falso, "DAIMON_HOST_PORT=8080\n   MONKEYGRAB_PROFILE=lite\n")
    env = {k: v for k, v in entorno_aislado(repo_falso).items() if not k.startswith("MONKEYGRAB_")}
    lanzador = repo_falso / "scripts" / "daimon"
    _aislar(repo_falso, env)
    # Se carga el lanzador con `status` para ejecutar solo su parte de
    # lectura (no arranca nada) y así poder llamar a rag_scoped_env a mano.
    hecho = subprocess.run(
        [
            "bash",
            "-c",
            # `status` devuelve !=0 cuando algún servicio está caído (en el
            # repo falso, todos), y ese código no debe abortar el shell que
            # después llama a rag_scoped_env.
            f'source "{lanzador}" status >/dev/null 2>&1 || true; '
            "rag_scoped_env; "
            'printf "perfil=%s\\n" "${MONKEYGRAB_PROFILE:-}"',
        ],
        capture_output=True,
        text=True,
        timeout=60,
        env=env,
    )

    assert hecho.stdout == "perfil=lite\n", f"salida: {hecho.stdout!r} stderr: {hecho.stderr!r}"


def test_modelo_de_oido_default_sin_config(repo_falso: Path) -> None:
    assert "modelo de oído:" in _status(repo_falso)
    assert "whisper/ggml-small.bin" in _status(repo_falso)


def test_modelo_de_oido_usa_el_elegido_en_modelos(repo_falso: Path) -> None:
    # El host escribe whisper.env cuando en Cerebro → Modelos se elige otro modelo.
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "whisper.env").write_text(
        "DAIMON_WHISPER_MODEL=/modelos/ggml-medium.bin\n", encoding="utf-8"
    )

    assert "modelo de oído: /modelos/ggml-medium.bin" in _status(repo_falso)


def test_restart_one_rechaza_los_hosts(repo_falso: Path) -> None:
    # Reiniciar un host desde un endpoint tiraría el chat: se rechaza. Con el modelo y el núcleo, `restart-one`
    # los acepta (lo usa el vigía del traje), así que la prueba usa `hostrs`, que sigue prohibido.
    # Nunca `llm` acá: este test corre con el entorno REAL y mataría el llama-server del autor.
    env_reinicio = entorno_aislado(repo_falso)
    _aislar(repo_falso, env_reinicio)
    hecho = subprocess.run(
        ["bash", str(repo_falso / "scripts" / "daimon"), "restart-one", "hostrs"],
        capture_output=True,
        text=True,
        timeout=60,
        env=env_reinicio,
    )

    assert hecho.returncode == 2
    assert "whisper" in hecho.stderr


def _pids(repo: Path) -> str:
    env_pids = entorno_aislado(repo)
    _aislar(repo, env_pids)
    hecho = subprocess.run(
        ["bash", str(repo / "scripts" / "daimon"), "pids"],
        capture_output=True,
        text=True,
        timeout=60,
        env=env_pids,
    )
    return hecho.stdout


def _linea_del_oido(salida: str) -> str:
    lineas = [linea for linea in salida.splitlines() if "oído" in linea]
    assert lineas, f"`pids` no listó el oído:\n{salida}"
    return lineas[0]


def test_el_oido_solo_reconoce_como_suyo_al_whisper_de_su_puerto(repo_falso: Path) -> None:
    # `restart-one whisper` (y `down`) matan lo que `pids` lista. El patrón era
    # "whisper-server" a secas: otro whisper.cpp de otro proyecto, o un editor
    # con un archivo de ese nombre abierto, caían en la volteada.
    ajeno = subprocess.Popen(["bash", "-c", "exec -a 'whisper-server --port 9999 -m otro.bin' sleep 120"])
    propio = subprocess.Popen(
        ["bash", "-c", "exec -a 'whisper-server -m x.bin --host 127.0.0.1 --port 8001 -l es' sleep 120"]
    )
    try:
        # Hasta que el `exec -a` se vea en /proc: sin eso, `pids` puede mirar un bash todavía sin su nombre.
        for proceso in (ajeno, propio):
            limite = time.monotonic() + 10
            while b"whisper-server" not in Path(f"/proc/{proceso.pid}/cmdline").read_bytes().split(b"\0")[0]:
                assert time.monotonic() < limite, "el proceso de mentira no arrancó"
                time.sleep(0.02)
        linea = _linea_del_oido(_pids(repo_falso))
        assert str(propio.pid) in linea
        assert str(ajeno.pid) not in linea
    finally:
        ajeno.kill()
        propio.kill()


def test_buscar_un_servicio_no_abre_un_programa_por_cada_proceso(repo_falso: Path) -> None:
    # Con 474 procesos, `daimon pids` tardaba 26 s y `down` otro tanto: por cada uno abría un `tr` y un `grep`.
    vivos = [subprocess.Popen(["sleep", "60"]) for _ in range(40)]
    try:
        contar = 'for p in grep tr; do eval "$p() { echo x >&2; command $p \\"\\$@\\"; }"; done'
        guion = f"{contar}; type pids_of > /dev/null || exit 9; grep x <<< x; pids_of whisper; true"
        hecho = _bash_con_funciones(repo_falso, guion)
        assert hecho.returncode == 0, hecho.stderr[-300:]
        # Entre 1 y 20: con cero, el contador no estaba puesto.
        assert 0 < hecho.stderr.count("x\n") < 20, hecho.stderr[-300:]
    finally:
        for proceso in vivos:
            proceso.kill()


def test_el_default_del_oido_es_el_mismo_en_el_lanzador_y_en_el_host() -> None:
    # Dos copias de la misma verdad: el lanzador y daimon_host/senses.py. Si una
    # cambia sola, Stack diría "Small elegido" con otro modelo andando.
    import re

    lanzador = LAUNCHER.read_text(encoding="utf-8")
    host = (ROOT / "services" / "host" / "daimon_host" / "senses.py").read_text(encoding="utf-8")
    archivo = re.search(r'whisper/(ggml-[a-z0-9.-]+\.bin)\}"', lanzador).group(1)
    por_defecto = re.search(r'DEFAULT_WHISPER_MODEL = "([a-z0-9.-]+)"', host).group(1)

    assert re.search(rf'"{por_defecto}": \{{[^}}]*"file": "{re.escape(archivo)}"', host), (archivo, por_defecto)
    assert 'Path.home() / "models" / "daimon" / "whisper"' in host
    assert "$HOME/models/daimon/whisper/" in lanzador


def test_modelo_de_oido_env_explicito_gana_al_config(repo_falso: Path) -> None:
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "whisper.env").write_text(
        "DAIMON_WHISPER_MODEL=/modelos/ggml-medium.bin\n", encoding="utf-8"
    )
    env = entorno_aislado(repo_falso)
    env["DAIMON_WHISPER_MODEL"] = "/a-mano/ggml-base.bin"

    _aislar(repo_falso, env)
    hecho = subprocess.run(
        ["bash", str(repo_falso / "scripts" / "daimon"), "status"], capture_output=True, text=True, timeout=60, env=env
    )

    assert "modelo de oído: /a-mano/ggml-base.bin" in hecho.stdout


def test_el_oido_arranca_con_el_modelo_elegido_no_solo_lo_anuncia(repo_falso: Path, tmp_path: Path) -> None:
    # `status` decía medium y `up` arrancaba small: los tests sólo miraban el echo.
    # Acá se arranca de verdad (con un binario de mentira que anota su argv).
    modelo = tmp_path / "ggml-medium.bin"
    modelo.write_bytes(b"m")
    argv = tmp_path / "argv.txt"
    binario = tmp_path / "whisper-server"
    binario.write_text(f'#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "{argv}"\n', encoding="utf-8")
    binario.chmod(0o755)
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "whisper.env").write_text(f"DAIMON_WHISPER_MODEL={modelo}\n", encoding="utf-8")
    puerto_libre = repo_falso / "bin"
    puerto_libre.mkdir()
    # Un `ss` que no ve nada escuchando: así `start_one` no se saltea el arranque
    # por el whisper real de la máquina, ni `wait_for` lo confunde con el nuestro.
    (puerto_libre / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (puerto_libre / "ss").chmod(0o755)
    env = entorno_aislado(repo_falso)
    env.update(DAIMON_WHISPER_BIN=str(binario), PATH=f"{puerto_libre}:{env['PATH']}")
    # Las funciones del lanzador sin su `case` final, dentro del repo falso para
    # que `REPO` siga resolviendo ahí: se llama a `start_one` y a nada más.
    texto = (repo_falso / "scripts" / "daimon").read_text(encoding="utf-8")
    funciones = repo_falso / "scripts" / "daimon-funciones"
    funciones.write_text(texto[: texto.index('case "${1:-up}" in')], encoding="utf-8")

    _aislar(repo_falso, env)
    subprocess.run(
        ["bash", "-c", f'source "{funciones}"; start_one whisper; sleep 1'],
        capture_output=True, text=True, timeout=60, env=env, check=True,
    )

    recibido = argv.read_text(encoding="utf-8").split("\n")
    assert recibido[recibido.index("-m") + 1] == str(modelo)
    assert recibido[recibido.index("--port") + 1] == "8001"


def _argv_del_oido(repo: Path, tmp_path: Path, **extra: str) -> list[str]:
    """Arranca el oído con un binario de mentira y devuelve los argumentos que recibió."""
    modelo = tmp_path / "ggml-small.bin"
    modelo.write_bytes(b"m")
    argv = tmp_path / "argv.txt"
    binario = tmp_path / "whisper-server"
    binario.write_text(f'#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "{argv}"\n', encoding="utf-8")
    binario.chmod(0o755)
    puerto_libre = repo / "bin"
    puerto_libre.mkdir()
    (puerto_libre / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (puerto_libre / "ss").chmod(0o755)
    env = entorno_aislado(repo)
    env.update(
        DAIMON_WHISPER_BIN=str(binario),
        DAIMON_WHISPER_MODEL=str(modelo),
        PATH=f"{puerto_libre}:{env['PATH']}",
        **extra,
    )
    texto = (repo / "scripts" / "daimon").read_text(encoding="utf-8")
    funciones = repo / "scripts" / "daimon-funciones"
    funciones.write_text(texto[: texto.index('case "${1:-up}" in')], encoding="utf-8")
    _aislar(repo, env)
    subprocess.run(
        ["bash", "-c", f'source "{funciones}"; start_one whisper; sleep 1'],
        capture_output=True, text=True, timeout=60, env=env, check=True,
    )
    return argv.read_text(encoding="utf-8").split("\n")


def test_el_oido_arranca_con_el_detector_de_voz(repo_falso: Path, tmp_path: Path) -> None:
    # Sin detector, Whisper convierte música, teclas y silencio en palabras («¡Para!», «Subtítulos por…»).
    detector = tmp_path / "silero.bin"
    detector.write_bytes(b"v")

    recibido = _argv_del_oido(repo_falso, tmp_path, DAIMON_WHISPER_VAD_MODEL=str(detector))

    assert "--vad" in recibido
    assert recibido[recibido.index("-vm") + 1] == str(detector)
    # Con los márgenes de fábrica recortaba el audio y «Hola.» volvía «Lo lanzó el target.» (22/12/2026).
    assert int(recibido[recibido.index("-vp") + 1]) >= 1500
    assert int(recibido[recibido.index("-vsd") + 1]) >= 2000


def test_el_oido_arranca_igual_si_falta_el_detector(repo_falso: Path, tmp_path: Path) -> None:
    # `--vad` con un archivo que no está deja al servidor sin transcribir nada.
    recibido = _argv_del_oido(repo_falso, tmp_path, DAIMON_WHISPER_VAD_MODEL=str(tmp_path / "no-esta.bin"))

    assert "-m" in recibido
    assert "--vad" not in recibido


def test_el_detector_se_encuentra_solo_en_la_carpeta_de_modelos(repo_falso: Path, tmp_path: Path) -> None:
    casa = tmp_path / "casa"
    detector = casa / "models/daimon/whisper/ggml-silero-v6.2.0.bin"
    detector.parent.mkdir(parents=True)
    detector.write_bytes(b"v")

    recibido = _argv_del_oido(repo_falso, tmp_path, HOME=str(casa))

    assert recibido[recibido.index("-vm") + 1] == str(detector)


def test_un_detector_de_la_carpeta_actual_no_se_usa(repo_falso: Path, tmp_path: Path) -> None:
    (tmp_path / "detector.bin").write_bytes(b"cualquier cosa")
    hecho = _bash_con_funciones(repo_falso, f'cd "{tmp_path}"; resolve_whisper_vad', {"HOME": str(tmp_path / "casa")})
    assert (hecho.returncode, hecho.stdout) == (0, ""), hecho


# --- RAG ligero: perfil automático y servicio `embed` -----------
#
# embeddinggemma-2 es el único embedder que Daimon arranca: lo sirve el servicio
# `embed` en CPU, también en `standard`, y se arranca SIEMPRE ANTES de `rag`.
# El perfil (`standard`/`lite`)
# sale de DAIMON_RAG_PROFILE si está seteado; si no, se deduce de la VRAM LIBRE
# (menos de DAIMON_RAG_MIN_FREE_MIB, 6000 por defecto, o sin GPU NVIDIA → `lite`),
# porque el modelo de chat de Daimon ya arrancó y se quedó su parte. En `lite` el
# lanzador también exporta MINERU_DEVICE_MODE=cpu: en GPU MinerU revienta con
# CUDA OOM al indexar. Las variables del headless no pisan un valor explícito.

def _funciones_del_lanzador(repo: Path) -> Path:
    """El lanzador sin su `case` final, sourceable para llamar a una función."""
    texto = (repo / "scripts" / "daimon").read_text(encoding="utf-8")
    funciones = repo / "scripts" / "daimon-funciones"
    funciones.write_text(texto[: texto.index('case "${1:-up}" in')], encoding="utf-8")
    return funciones


def _bash_con_funciones(repo: Path, guion: str, extra_env: dict[str, str] | None = None, *, plazo: float = 60):
    env = entorno_aislado(repo)
    if extra_env:
        env.update(extra_env)
    _aislar(repo, env)  # `start_one` levanta procesos: sin puertos de prueba no se llama
    funciones = _funciones_del_lanzador(repo)
    return subprocess.run(
        ["bash", "-c", f'source "{funciones}"; {guion}'],
        capture_output=True, text=True, timeout=plazo, env=env,
    )


@pytest.mark.parametrize("svc", ["hostrs", "voice", "whisper", "shell"])
def test_prender_un_servicio_vuelve_aunque_otro_programa_lea_la_salida(
    repo_falso: Path, tmp_path: Path, svc: str
) -> None:
    """Un agente o un script leen la salida por una tubería: el servicio se la quedaba y el comando no volvía nunca."""
    anotado = tmp_path / "pid"
    vive = f'#!/usr/bin/env bash\necho $$ > "{anotado}"\nexec sleep 40\n'
    programas = tmp_path / "programas"
    for programa in (
        repo_falso / "services" / "host-rs" / "target" / "release" / "host-rs",
        programas / "whisper-server",
        programas / "pnpm",
        programas / "voz",
    ):
        programa.parent.mkdir(parents=True, exist_ok=True)
        programa.write_text(vive, encoding="utf-8")
        programa.chmod(0o755)
    (programas / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (programas / "ss").chmod(0o755)
    modelo = tmp_path / "ggml-small.bin"
    modelo.write_bytes(b"m")
    dist = repo_falso / "apps" / "shell" / "dist" / "index.html"
    dist.parent.mkdir(parents=True)
    dist.write_text("<!doctype html>", encoding="utf-8")
    (repo_falso / "package.json").write_text(json.dumps({"scripts": {"voice:serve": "exec voz"}}), encoding="utf-8")
    _env_con(repo_falso, "")
    try:
        prendido = _bash_con_funciones(
            repo_falso,
            f"start_one {svc}",
            {
                "PATH": f"{programas}:{os.environ['PATH']}",
                "DAIMON_VOICE_SCRIPT": "voice:serve",
                "DAIMON_WHISPER_BIN": str(programas / "whisper-server"),
                "DAIMON_WHISPER_MODEL": str(modelo),
            },
            plazo=10,
        )
        assert prendido.returncode == 0, prendido.stdout + prendido.stderr
        limite = time.monotonic() + 5
        while not anotado.exists() and time.monotonic() < limite:
            time.sleep(0.05)
        assert Path(f"/proc/{anotado.read_text().strip()}").exists(), "el servicio tiene que seguir prendido"
    finally:
        if anotado.exists():
            os.kill(int(anotado.read_text()), signal.SIGKILL)


def _default_de_puerto(repo: Path, svc: str) -> str:
    """El default de `port_of` SIN entorno aislado: sólo lee un número, no levanta nada."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    funciones = _funciones_del_lanzador(repo)
    hecho = subprocess.run(
        ["bash", "-c", f'source "{funciones}"; port_of {svc}'], capture_output=True, text=True, timeout=60, env=env
    )
    return hecho.stdout.strip()


def _pattern_of(repo: Path, svc: str) -> str:
    hecho = _bash_con_funciones(repo, f"pattern_of {svc}")
    assert hecho.returncode == 0, hecho.stderr
    return hecho.stdout.strip()


def _matchea(patron: str, linea_de_comando: str) -> bool:
    return subprocess.run(["grep", "-Eq", patron], input=linea_de_comando, text=True).returncode == 0


def test_embed_aparece_con_standard_y_con_lite(repo_falso: Path) -> None:
    # El embedder por defecto de MonkeyGrab es embeddinggemma-2 y lo sirve el
    # servicio `embed`: aparece en ambos perfiles, no solo en `lite`.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")
    assert "embeddings (embeddinggemma-2)" in _status(repo_falso)

    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")
    assert "embeddings (embeddinggemma-2)" in _status(repo_falso)


def test_embed_aparece_por_defecto(repo_falso: Path) -> None:
    # Sin .env, el default es `standard` y MonkeyGrab incrusta con embeddinggemma-2: el
    # servicio `embed` que lo sirve tiene que estar aunque nadie lo declare.
    assert "embeddings (embeddinggemma-2)" in _status(repo_falso)


@pytest.mark.parametrize("env_rag", ["", "DAIMON_RAG_PROFILE=lite\n"], ids=["standard", "lite"])
def test_embed_arranca_antes_que_rag(repo_falso: Path, env_rag: str) -> None:
    _env_con(repo_falso, env_rag)
    salida = _status(repo_falso)

    assert salida.index("embeddings (embeddinggemma-2)") < salida.index("RAG (MonkeyGrab)")


def test_status_muestra_el_perfil_rag_explicito(repo_falso: Path) -> None:
    # DAIMON_RAG_PROFILE en el .env manda sobre cualquier detección.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")
    assert "perfil RAG: standard" in _status(repo_falso)
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")
    assert "perfil RAG: lite" in _status(repo_falso)


def _nvidia_smi_falso(repo: Path, salida: str) -> Path:
    """Un `nvidia-smi` de mentira que imprime la VRAM indicada y anota su argv."""
    bin_dir = repo / "nvidia-falso"
    bin_dir.mkdir(exist_ok=True)
    falso = bin_dir / "nvidia-smi"
    falso.write_text(
        "#!/usr/bin/env bash\n"
        f'printf "%s\\n" "$@" > "{bin_dir / "args.txt"}"\n'
        f'printf "%s\\n" "{salida}"\n',
        encoding="utf-8",
    )
    falso.chmod(0o755)
    return bin_dir


def _status_con_vram(repo: Path, salida: str) -> str:
    bin_dir = _nvidia_smi_falso(repo, salida)
    return _status(repo, {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"})


def test_perfil_auto_consulta_la_vram_libre(repo_falso: Path) -> None:
    # La decisión mira lo que le QUEDA a la GPU cuando arranca `rag`: el modelo
    # de chat arrancó antes y se quedó su parte, así que la VRAM total de la
    # tarjeta no dice cuánto entra. Se exige el query de memoria libre.
    _status_con_vram(repo_falso, "8192")

    args = (repo_falso / "nvidia-falso" / "args.txt").read_text(encoding="utf-8")
    assert "--query-gpu=memory.free" in args


def test_perfil_auto_con_vram_chica_es_lite(repo_falso: Path) -> None:
    assert "perfil RAG: lite" in _status_con_vram(repo_falso, "4096")


def test_perfil_auto_con_vram_grande_es_standard(repo_falso: Path) -> None:
    assert "perfil RAG: standard" in _status_con_vram(repo_falso, "8192")


def test_perfil_auto_sin_nvidia_smi_es_lite(repo_falso: Path) -> None:
    # PATH sin nvidia-smi y sin ningún otro binario: `rag_profile` cae a `lite`
    # en vez de reventar. `bash` se invoca por ruta absoluta (ver _status).
    vacio = repo_falso / "sin-gpu"
    vacio.mkdir()
    assert "perfil RAG: lite" in _status(repo_falso, {"PATH": str(vacio)})


def test_perfil_explicito_en_env_gana_a_la_vram(repo_falso: Path) -> None:
    # Con standard escrito en el .env, una GPU de 4 GB NO lo baja a lite.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")
    assert "perfil RAG: standard" in _status_con_vram(repo_falso, "4096")

    # Y al revés: lite explícito se queda en lite aunque la GPU sea grande.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")
    assert "perfil RAG: lite" in _status_con_vram(repo_falso, "8192")


def test_el_umbral_de_vram_libre_se_puede_bajar_por_env(repo_falso: Path) -> None:
    # DAIMON_RAG_MIN_FREE_MIB sale del entorno o del .env (scoped_env). Con el
    # umbral en 3000, 4096 MiB libres ya no alcanzan para bajar a `lite`.
    _env_con(repo_falso, "DAIMON_RAG_MIN_FREE_MIB=3000\n")

    assert "perfil RAG: standard" in _status_con_vram(repo_falso, "4096")


def _dumpear_rag(repo: Path, extra_env: dict[str, str] | None = None) -> dict[str, str]:
    """Arranca `rag` con un headless de mentira que anota su entorno."""
    dump = repo / "rag-env.txt"
    roots = {"DAIMON_MONKEYGRAB_ROOT": repo / "mg", "DAIMON_MONKEYGRAB_LITE_ROOT": repo / "mg-lite"}
    for mg in roots.values():
        (mg / ".venv" / "bin").mkdir(parents=True)
        falso = mg / ".venv" / "bin" / "python"
        falso.write_text(
            "#!/usr/bin/env bash\n"
            "{\n"
            '  printf "MONKEYGRAB_PROFILE=%s\\n" "${MONKEYGRAB_PROFILE:-}"\n'
                '  printf "MONKEYGRAB_EMBEDDER_URL=%s\\n" "${MONKEYGRAB_EMBEDDER_URL:-}"\n'
                '  printf "MINERU_DEVICE_MODE=%s\\n" "${MINERU_DEVICE_MODE:-}"\n'
                '  printf "RERANKER_DEVICE=%s\\n" "${RERANKER_DEVICE:-}"\n'
            '  printf "CHECKOUT=%s\\n" "$PWD"\n'
            '} > "$DUMP"\n'
            "sleep 1\n",
            encoding="utf-8",
        )
        falso.chmod(0o755)
    env_file = repo / "services" / "host" / ".env"
    env_file.write_text(
        env_file.read_text(encoding="utf-8")
        + "".join(f"{k}={v}\n" for k, v in roots.items()),
        encoding="utf-8",
    )
    # Un `ss` que no ve nada escuchando, para que start_one no se saltee el rag
    # por el MonkeyGrab real de la máquina.
    bin_dir = repo / "bin"
    bin_dir.mkdir(exist_ok=True)
    (bin_dir / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (bin_dir / "ss").chmod(0o755)

    extra = {"DUMP": str(dump), "PATH": f"{bin_dir}:{os.environ['PATH']}"}
    if extra_env:
        extra.update(extra_env)
    hecho = _bash_con_funciones(repo, "start_one rag", extra)
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr

    import time

    limite = time.monotonic() + 5
    while not dump.exists() and time.monotonic() < limite:
        time.sleep(0.1)
    assert dump.exists(), "el headless de mentira no dejó su entorno"

    valores: dict[str, str] = {}
    for linea in dump.read_text(encoding="utf-8").splitlines():
        clave, _, valor = linea.partition("=")
        valores[clave] = valor
    return valores


def test_rag_lite_exporta_perfil_y_url_del_embedder(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\nDAIMON_EMBED_PORT=8099\n")

    valores = _dumpear_rag(repo_falso)

    assert valores["MONKEYGRAB_PROFILE"] == "lite"
    assert valores["MONKEYGRAB_EMBEDDER_URL"] == "http://127.0.0.1:8099"
    # El perfil lite vive en la rama rag-lite de MonkeyGrab: su checkout aparte.
    assert valores["CHECKOUT"] == str(repo_falso / "mg-lite")


def test_rag_standard_no_fuerza_perfil_pero_si_la_url_del_embedder(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")

    valores = _dumpear_rag(repo_falso)

    assert valores["MONKEYGRAB_PROFILE"] == "", "standard no debe forzar el preset lite"
    assert valores["MONKEYGRAB_EMBEDDER_URL"] == "http://127.0.0.1:8091"
    # standard es el RAG completo: main de MonkeyGrab.
    assert valores["CHECKOUT"] == str(repo_falso / "mg")


def test_rag_lite_corre_mineru_en_cpu(repo_falso: Path) -> None:
    # En `lite` MinerU no tiene VRAM para él (GPU chica, ocupada por el chat, o
    # ninguna): en GPU revienta con CUDA OOM al indexar, así que el lanzador lo
    # manda a CPU.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")

    valores = _dumpear_rag(repo_falso)

    assert valores["MINERU_DEVICE_MODE"] == "cpu"


def test_rag_standard_deja_mineru_en_su_default(repo_falso: Path) -> None:
    # `standard` tiene GPU para MinerU: no se le fuerza CPU.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")

    valores = _dumpear_rag(repo_falso)

    assert valores["MINERU_DEVICE_MODE"] == ""


def test_rag_lite_no_pisa_un_mineru_explicito(repo_falso: Path) -> None:
    # Un MINERU_DEVICE_MODE explícito en el entorno del proceso manda sobre el
    # default de `lite`.
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")

    valores = _dumpear_rag(repo_falso, {"MINERU_DEVICE_MODE": "cuda"})

    assert valores["MINERU_DEVICE_MODE"] == "cuda"


def test_rag_lite_corre_el_reranker_en_cpu(repo_falso: Path) -> None:
    # Desde rag-lite 1ceae8b el preset lite prende el reranker; en la placa de 4 GB, al lado del
    # modelo de Daimon, cargarlo en CUDA hacía fallar cada pregunta (6/12).
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")
    assert _dumpear_rag(repo_falso)["RERANKER_DEVICE"] == "cpu"


def test_rag_lite_no_pisa_un_reranker_explicito(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")
    assert _dumpear_rag(repo_falso, {"RERANKER_DEVICE": "cuda"})["RERANKER_DEVICE"] == "cuda"


def test_rag_standard_deja_el_reranker_en_su_default(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=standard\n")
    assert _dumpear_rag(repo_falso)["RERANKER_DEVICE"] == ""


def test_rag_lite_sin_checkout_lite_falla_sin_caer_en_el_completo(repo_falso: Path) -> None:
    # main de MonkeyGrab ya no trae el preset lite: arrancarlo con 4 GB haría
    # OOM. Mejor un error que nombre la variable que falta.
    mg = repo_falso / "mg"
    (mg / ".venv" / "bin").mkdir(parents=True)
    (mg / ".venv" / "bin" / "python").write_text("#!/usr/bin/env bash\n", encoding="utf-8")
    (mg / ".venv" / "bin" / "python").chmod(0o755)
    _env_con(repo_falso, f"DAIMON_RAG_PROFILE=lite\nDAIMON_MONKEYGRAB_ROOT={mg}\n")
    # `ss` falso: con el MonkeyGrab real de la máquina en :5050, start_one se
    # saltearía el arranque y devolvería 0 en vez del error que probamos.
    bin_dir = repo_falso / "bin"
    bin_dir.mkdir(exist_ok=True)
    (bin_dir / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (bin_dir / "ss").chmod(0o755)

    hecho = _bash_con_funciones(
        repo_falso,
        "start_one rag",
        {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"},
    )

    assert hecho.returncode == 2
    assert "DAIMON_MONKEYGRAB_LITE_ROOT" in hecho.stdout


@pytest.mark.parametrize(
    ("perfil", "pin"),
    [("standard", "monkeygrab.pin"), ("lite", "monkeygrab-lite.pin")],
)
def test_el_pin_sigue_al_perfil(repo_falso: Path, perfil: str, pin: str) -> None:
    _env_con(repo_falso, f"DAIMON_RAG_PROFILE={perfil}\n")

    hecho = _bash_con_funciones(repo_falso, "rag_pin_path", {})

    assert hecho.stdout.strip() == str(repo_falso / "services" / "host" / pin)


def test_rag_lite_no_pisa_un_valor_explicito(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_RAG_PROFILE=lite\n")

    valores = _dumpear_rag(
        repo_falso,
        {"MONKEYGRAB_PROFILE": "custom", "MONKEYGRAB_EMBEDDER_URL": "http://otro:1234"},
    )

    assert valores["MONKEYGRAB_PROFILE"] == "custom"
    assert valores["MONKEYGRAB_EMBEDDER_URL"] == "http://otro:1234"


CMD_EMBED = (
    "llama-server -m /x/embeddinggemma-2-Q8_0.gguf "
    "--mmproj /x/mmproj-embeddinggemma-2-Q8_0.gguf --embedding -ngl 0 "
    "--no-mmproj-offload --host 127.0.0.1 --port 8091 -c 8192 -ub 8192 -b 8192 "
    "--alias daimon-embed"
)
CMD_LLM = "llama-server --model /x/qwen.gguf --alias qwen3-vl-30b --port 8095"  # puerto de prueba
CMD_HELPER = "llama-server --model /x/qwen0.6.gguf --alias daimon-helper --port 8002"


def test_los_patrones_embed_llm_y_helper_no_se_pisan(repo_falso: Path) -> None:
    # `down`/`pids` matan por patrón (nunca por PPID): si el del embedder
    # matcheara el llama-server del modelo principal, `down` apagaría el chat.
    embed = _pattern_of(repo_falso, "embed")
    llm = _pattern_of(repo_falso, "llm")
    helper = _pattern_of(repo_falso, "helper")

    assert _matchea(embed, CMD_EMBED)

    assert not _matchea(embed, CMD_LLM)
    assert not _matchea(embed, CMD_HELPER)
    assert not _matchea(llm, CMD_EMBED)
    assert not _matchea(helper, CMD_EMBED)

    # El resto sigue reconociendo lo suyo.
    assert _matchea(llm, CMD_LLM)
    assert _matchea(helper, CMD_HELPER)


def _es_del_servicio(repo: Path, svc: str, linea_de_comando: str) -> bool:
    return _bash_con_funciones(repo, f"is_service_cmd {svc} '{linea_de_comando}'").returncode == 0


def test_apagar_el_modelo_no_apaga_el_auxiliar(repo_falso: Path) -> None:
    # Los dos arrancan con «llama-server --model»: el patrón solo no los distingue, y
    # `DAIMON_SERVICES=llm daimon down` se llevaba al auxiliar (25/11).
    assert _es_del_servicio(repo_falso, "llm", CMD_LLM)
    assert not _es_del_servicio(repo_falso, "llm", CMD_HELPER)
    assert _es_del_servicio(repo_falso, "helper", CMD_HELPER)
    assert not _es_del_servicio(repo_falso, "helper", CMD_LLM)
    assert not _es_del_servicio(repo_falso, "llm", CMD_EMBED)


CMD_LLM_OTRO_PUERTO = "/x/motor/llama-server --model /x/mellum.gguf --host 127.0.0.1 --port 8010 --alias mellum2.1"
CMD_NUCLEO_OTRO = "/x/llama-server --host 127.0.0.1 --port 8015 --models-preset /x/daimon-o/nucleo-models.ini --models-max 3"


def test_el_daimon_o_suelto_en_otros_puertos_no_es_de_este_lanzador(repo_falso: Path) -> None:
    # `scripts/daimon-o` levanta los mismos motores: con el patrón solo, `daimon down` los apagaba.
    assert not _es_del_servicio(repo_falso, "llm", CMD_LLM_OTRO_PUERTO)
    assert not _es_del_servicio(repo_falso, "nucleo", CMD_NUCLEO_OTRO)
    # Un puerto que sólo empieza igual tampoco es el nuestro.
    assert not _es_del_servicio(repo_falso, "llm", CMD_LLM.replace("--port 8095", "--port 80951"))
    # Los de Daimon, en sus puertos, y el envoltorio que todavía no tiene puerto, sí.
    assert _es_del_servicio(repo_falso, "llm", CMD_LLM)
    assert _es_del_servicio(repo_falso, "nucleo", CMD_VISION)
    assert _es_del_servicio(repo_falso, "llm", f"bash {repo_falso}/scripts/start-llm.sh")
    # El wrapper de OTRO clon no es nuestro: `stop-one` lo mataría.
    assert not _es_del_servicio(repo_falso, "llm", "bash /repo/scripts/start-llm.sh")
    assert _es_del_servicio(repo_falso, "nucleo", f"bash {repo_falso}/scripts/start-nucleo.sh")


def _es_del_servicio_ps1(tmp_path: Path, svc: str, linea: str, puerto: int) -> bool:
    guion = tmp_path / "es-del-servicio.ps1"
    guion.write_text(
        f"{_funcion_ps1('Get-PatternOf')}\n{_funcion_ps1('Test-ServiceCommand')}\n"
        "Write-Output (Test-ServiceCommand $env:PRUEBA_SVC $env:PRUEBA_LINEA ([int]$env:PRUEBA_PUERTO))\n",
        encoding="utf-8",
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(PRUEBA_SVC=svc, PRUEBA_LINEA=linea, PRUEBA_PUERTO=str(puerto))
    hecho = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(guion)], env=env, capture_output=True, text=True, check=True
    )
    return hecho.stdout.strip() == "True"


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
def test_en_windows_el_modelo_no_se_confunde_con_el_auxiliar_ni_con_otro_puerto(tmp_path: Path) -> None:
    exe = r'"C:\Daimon\llama-server.exe"'
    llm = f"{exe} --model C:\\m\\mellum.gguf --host 127.0.0.1 --port 8000 --alias mellum2.1"
    auxiliar = f"{exe} --model C:\\m\\qwen0.6.gguf --alias daimon-helper --host 127.0.0.1 --port 8002"
    nucleo = f"{exe} --host 127.0.0.1 --port 8005 --models-preset C:\\r\\nucleo-models.ini --models-max 3"

    assert _es_del_servicio_ps1(tmp_path, "llm", llm, 8000)
    assert not _es_del_servicio_ps1(tmp_path, "llm", auxiliar, 8000)
    assert _es_del_servicio_ps1(tmp_path, "helper", auxiliar, 8002)
    assert not _es_del_servicio_ps1(tmp_path, "llm", llm.replace("--port 8000", "--port 8010"), 8000)
    assert _es_del_servicio_ps1(tmp_path, "nucleo", nucleo, 8005)
    assert not _es_del_servicio_ps1(tmp_path, "nucleo", nucleo.replace("--port 8005", "--port 8015"), 8005)
    assert _es_del_servicio_ps1(tmp_path, "llm", "powershell -File C:\\Daimon\\scripts\\start-llm.ps1", 8000)


def test_start_one_embed_usa_las_rutas_del_env(repo_falso: Path) -> None:
    # El .env manda (scoped_env), igual que para el resto de los servicios: si
    # DAIMON_EMBED_LLAMA_SERVER/MODEL_DIR están ahí, start_one los usa en vez
    # de caer a los defaults de $HOME.
    shutil.copy(ROOT / "scripts" / "start-embed.sh", repo_falso / "scripts" / "start-embed.sh")
    bin_dir = repo_falso / "embed-bin"
    bin_dir.mkdir()
    centinela = repo_falso / "embed-corrio"
    falso = bin_dir / "llama-server"
    falso.write_text(f'#!/usr/bin/env bash\ntouch "{centinela}"\n', encoding="utf-8")
    falso.chmod(0o755)
    modelos = repo_falso / "embed-modelos"
    modelos.mkdir()
    (modelos / "embeddinggemma-2-Q8_0.gguf").write_text("g")
    (modelos / "mmproj-embeddinggemma-2-Q8_0.gguf").write_text("p")
    _env_con(
        repo_falso,
        "DAIMON_RAG_PROFILE=lite\n"
        "DAIMON_EMBED_PORT=18091\n"
        f"DAIMON_EMBED_LLAMA_SERVER={falso}\n"
        f"DAIMON_EMBED_MODEL_DIR={modelos}\n",
    )
    # `ss` falso: el puerto figura libre, así start_one no se saltea el arranque.
    ss_dir = repo_falso / "bin"
    ss_dir.mkdir(exist_ok=True)
    (ss_dir / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (ss_dir / "ss").chmod(0o755)

    hecho = _bash_con_funciones(
        repo_falso,
        "start_one embed",
        {"PATH": f"{ss_dir}{os.pathsep}{os.environ['PATH']}"},
    )
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr

    import time

    limite = time.monotonic() + 5
    while not centinela.exists() and time.monotonic() < limite:
        time.sleep(0.1)
    assert centinela.exists(), "start_one debe usar el binario del .env"


# --- el preview del shell no roba puertos ni reporta ajenos ------
#
# El shell del stack se sirve con `vite preview` DETACHADO (setsid nohup, sigue
# vivo tras cerrar la terminal). En el 5173 —el default de Vite— le robaba el
# puerto a cualquier otro proyecto de la máquina: su dev server se mudaba en
# silencio y la URL de siempre respondía con la web de Daimon. Dos contratos:
# el puerto del shell no puede ser un default de framework (eso lo fija el test
# de paridad), y `up`/`status` no pueden reportar como propio un puerto cuyo
# dueño no matchea el patrón del servicio.

SHELL_PREVIEW = "node {repo}/apps/shell/node_modules/vite/bin/vite.js preview --port 5273"


def _ss_falso(repo: Path, puerto: int, pid: int) -> Path:
    """Un `ss` de mentira que ve UN puerto escuchando, dueño `pid`.

    `listening()` corre `ss -tln` (sin pid) y `owner_pid()` `ss -tlnp`: la
    variante con -p añade users:((...)). El lanzador grepea el puerto sobre la
    salida, así que una sola línea basta.
    """
    bin_dir = repo / "ss-falso"
    bin_dir.mkdir(exist_ok=True)
    linea = f"LISTEN 0 511 127.0.0.1:{puerto} 0.0.0.0:*"
    (bin_dir / "ss").write_text(
        "#!/usr/bin/env bash\n"
        'case "$*" in\n'
        f"  *tlnp*) echo '{linea} users:((\"ajeno\",pid={pid},fd=28))' ;;\n"
        f"  *) echo '{linea}' ;;\n"
        "esac\n",
        encoding="utf-8",
    )
    (bin_dir / "ss").chmod(0o755)
    return bin_dir


def _status_shell(repo: Path, extra_env: dict[str, str]) -> tuple[str, str]:
    salida = _status(repo, extra_env)
    linea = next((l for l in salida.splitlines() if "app (shell)" in l), "")
    return salida, linea


def test_status_marca_ajeno_un_puerto_ocupado_por_otro_proyecto(repo_falso: Path) -> None:
    # Un `vite preview` de OTRO proyecto en el puerto del shell: reportarlo
    # "up" es mentir igual que el "caído" falso, y la URL de abajo señalaría
    # la web ajena.
    ajeno = subprocess.Popen(["sleep", "30"])
    try:
        bin_dir = _ss_falso(repo_falso, 5273, ajeno.pid)
        salida, linea_shell = _status_shell(repo_falso, {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"})

        assert "lo ocupa un proceso ajeno" in linea_shell, salida
        assert "NO es Daimon" in salida
        assert "la app:" not in salida, "la URL no puede apuntar a la web de otro proyecto"
    finally:
        ajeno.kill()


def test_status_sigue_reportando_suyo_el_preview_del_shell(repo_falso: Path) -> None:
    # El dueño legítimo: un proceso cuyo cmdline matchea el patrón del shell
    # (anclado al repo). No hay que asustar con "ajeno" lo que es nuestro.
    import time

    propio = subprocess.Popen(
        ["bash", "-c", f"exec -a '{SHELL_PREVIEW.format(repo=repo_falso)}' sleep 30"]
    )
    try:
        bin_dir = _ss_falso(repo_falso, 5273, propio.pid)
        limite = time.monotonic() + 5
        while True:
            salida, linea_shell = _status_shell(
                repo_falso, {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"}
            )
            if ("up" in linea_shell and "ajeno" not in linea_shell) or time.monotonic() > limite:
                break
            time.sleep(0.2)

        assert "up" in linea_shell, salida
        assert "la app: http://127.0.0.1:5273/" in salida

        # La instalada tiene su ventana: lo que haya en ese puerto es de un clon.
        (repo_falso / "PAQUETE").touch()
        assert "la app:" not in _status(repo_falso, {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"})
    finally:
        propio.kill()


def test_up_no_arranca_el_shell_con_el_puerto_en_manos_ajenas(repo_falso: Path) -> None:
    # Sin guard, `start_one` veía el puerto ocupado, decía "ya está — no lo
    # toco" y `up` terminaba con la app "servida" que era la de otro.
    ajeno = subprocess.Popen(["sleep", "30"])
    try:
        bin_dir = _ss_falso(repo_falso, 5273, ajeno.pid)
        hecho = _bash_con_funciones(
            repo_falso,
            "start_one shell",
            {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"},
        )

        assert hecho.returncode == 2, hecho.stdout + hecho.stderr
        assert "proceso ajeno a Daimon" in hecho.stdout
        assert "NO se sirve" in hecho.stdout
    finally:
        ajeno.kill()


# --- La ventana del modelo llega al host -------------------------------------
#
# El host recorta la conversación del agente antes de pasarse de la ventana
# y el Resumen del editor muestra qué parte ocupó; las dos cosas leen
# `DAIMON_CTX`, pero el lanzador sólo se la pasaba a llama-server
# (`start-llm.sh`). Visto el 24/10/2026: Contexto sin porcentaje en local.


def test_ventana_del_modelo_default_sin_config(repo_falso: Path) -> None:
    assert "ventana del modelo: 16384" in _status(repo_falso)


def test_ventana_del_modelo_usa_la_del_config_del_modelo(repo_falso: Path) -> None:
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "local-model.env").write_text("DAIMON_CTX=8192\n", encoding="utf-8")

    assert "ventana del modelo: 8192" in _status(repo_falso)


def test_ventana_del_modelo_env_explicito_gana_al_config(repo_falso: Path) -> None:
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "local-model.env").write_text("DAIMON_CTX=8192\n", encoding="utf-8")

    assert "ventana del modelo: 32768" in _status(repo_falso, {"DAIMON_CTX": "32768"})


def test_el_host_recibe_la_ventana_del_modelo() -> None:
    bash = LAUNCHER.read_text(encoding="utf-8")
    bloque_host = bash[bash.index("    host)\n") : bash.index("    embed)\n")]
    assert 'DAIMON_CTX="$(resolve_model_ctx)"' in bloque_host

    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    bloque_ps1 = ps1[ps1.index('            "host" {') :]
    bloque_ps1 = bloque_ps1[: bloque_ps1.index("Start-Background")]
    assert '$vars["DAIMON_CTX"] = Resolve-ModelCtx' in bloque_ps1


# ── El modelo que pide MonkeyGrab ─────────────────────────────────────────────
# 30/10: el RAG pedía `qwen3-vl-30b` fijo con Gemma cargada, y la puerta cruda del host
# contestaba 404 "unknown model": indexaba bien y no podía responder ninguna pregunta.
# 20/11: lo mismo otra vez. El lanzador le pasaba el alias de `local-model.env` (`gemma4-e4b`)
# y desde el núcleo el host sirve `daimon-charla`: 404 en cada pregunta a los documentos.
# El lanzador ya no adivina el nombre: pide `local`, que para el host es «el que tenga cargado».


def _modelo_del_rag(repo: Path, env: dict[str, str] | None = None) -> str:
    bash = LAUNCHER.read_text(encoding="utf-8")
    funciones = "\n".join(
        bash[bash.index(f"{nombre}() {{") : bash.index("\n}\n", bash.index(f"{nombre}() {{")) + 3]
        for nombre in ("env_value", "scoped_env", "resolve_rag_model")
    )
    script = f'REPO="{repo}"; ENV_FILE="{repo}/services/host/.env"\n{funciones}\nresolve_rag_model\n'
    limpio = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    return subprocess.run(
        ["bash", "-c", script], env={**limpio, **(env or {})}, capture_output=True, text=True, check=True
    ).stdout.strip()


def _nombre_estable_del_host() -> str:
    rutas = (ROOT / "services" / "host" / "daimon_host" / "routes" / "models_routes.py").read_text(encoding="utf-8")
    return re.search(r'^LOCAL_MODEL = "([^"]+)"', rutas, re.MULTILINE).group(1)


def test_el_rag_pide_el_modelo_local_por_su_nombre_estable(tmp_path: Path) -> None:
    assert _modelo_del_rag(tmp_path) == _nombre_estable_del_host() == "local"


def test_el_alias_de_llama_server_no_decide_lo_que_pide_el_rag(tmp_path: Path) -> None:
    """El alias es de quien arranca llama-server; con el núcleo el host sirve otro nombre."""
    (tmp_path / ".daimon-runtime").mkdir()
    (tmp_path / ".daimon-runtime" / "local-model.env").write_text(
        "DAIMON_LLM_ALIAS=gemma4-e4b\n", encoding="utf-8"
    )
    assert _modelo_del_rag(tmp_path) == "local"


def test_el_modelo_explicito_gana(tmp_path: Path) -> None:
    assert _modelo_del_rag(tmp_path, {"DAIMON_LLM_MODEL": "otro"}) == "otro"


def test_los_dos_lanzadores_piden_el_modelo_del_rag_igual() -> None:
    assert 'llm_model="$(resolve_rag_model)"' in LAUNCHER.read_text(encoding="utf-8")
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    assert "$llmModel = Resolve-RagModel" in ps1
    cuerpo = ps1[ps1.index("function Resolve-RagModel {") :]
    cuerpo = cuerpo[: cuerpo.index("\n}\n")]
    assert 'Get-ScopedEnv "DAIMON_LLM_MODEL" ""' in cuerpo
    assert '$modelo = "local"' in cuerpo
    assert "DAIMON_LLM_ALIAS" not in cuerpo


# --- El pensamiento del modelo llega al host, igual que lo ve llama-server ---
#
# Con `DAIMON_LLM_THINKING=agente` llama-server arranca callado pero deja que un
# pedido prenda el pensamiento, y el agente de código lo prende sólo si el host
# recibió ese mismo valor. Si el host cree «agente» y llama-server arrancó con
# el pensamiento prohibido, el razonamiento sale pegado en la respuesta, sin
# ninguna marca (medido el 9/11/2026): después no se puede detectar, hay que
# impedirlo acá. Por eso el host recibe lo que resuelve `start-llm.sh` —que
# sourcea `local-model.env` ENCIMA del entorno: el archivo gana, al revés que
# con la ventana— y no lo que digan `services/host/.env` o `env_native.sh`,
# que llama-server nunca ve.


def test_pensamiento_del_modelo_default_apagado(repo_falso: Path) -> None:
    assert "pensamiento del modelo: 0" in _status(repo_falso)


def test_pensamiento_del_modelo_usa_el_del_config_del_modelo(repo_falso: Path) -> None:
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "local-model.env").write_text(
        'DAIMON_LLM_THINKING="agente"\n', encoding="utf-8"
    )

    assert "pensamiento del modelo: agente" in _status(repo_falso)


def test_pensamiento_del_modelo_el_config_gana_al_entorno(repo_falso: Path) -> None:
    # Al revés que la ventana: `start-llm.sh` sourcea el archivo encima del entorno.
    (repo_falso / ".daimon-runtime").mkdir()
    (repo_falso / ".daimon-runtime" / "local-model.env").write_text(
        "DAIMON_LLM_THINKING=0\n", encoding="utf-8"
    )

    assert "pensamiento del modelo: 0" in _status(
        repo_falso, {"DAIMON_LLM_THINKING": "agente"}
    )
    assert "pensamiento del modelo: agente" in _status(
        repo_falso,
        {"DAIMON_LLM_THINKING": "agente", "DAIMON_LOCAL_MODEL_CONFIG": "/dev/null"},
    )


def _permite_pensar(args: list[str] | None) -> bool:
    """llama-server arrancó callado y dejando que un pedido prenda el pensamiento."""
    if args is None or "--reasoning-budget" not in args:
        return False
    callado = json.loads(args[args.index("--chat-template-kwargs") + 1]) == {
        "enable_thinking": False
    }
    return args[args.index("--reasoning-budget") + 1] == "-1" and callado


def _arranque_con_pensamiento(
    repo: Path,
    *,
    config: str | None = None,
    entorno: dict[str, str] | None = None,
    punto_env: str = "",
    nativo: str | None = None,
) -> tuple[list[str] | None, str]:
    """Arranca `llm` y `host` de mentira con la misma configuración.

    Devuelve los argumentos con los que arrancó llama-server (None si el
    lanzador se negó) y el `DAIMON_LLM_THINKING` que recibió el host.
    """
    shutil.copy(ROOT / "scripts" / "start-llm.sh", repo / "scripts" / "start-llm.sh")
    args_llama = repo / "llama-args.json"
    espia = repo / "llama-server"
    espia.write_text(
        "#!/usr/bin/env python3\nimport json, os, sys\n"
        f'open("{args_llama}.tmp", "w").write(json.dumps(sys.argv[1:]))\n'
        f'os.replace("{args_llama}.tmp", "{args_llama}")\n',
        encoding="utf-8",
    )
    espia.chmod(0o755)
    visto = repo / "host-pensar.txt"
    python = repo / "services" / "host" / ".venv" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.write_text(
        # El lanzador le pide primero la carpeta de datos (`-m daimon_host.datos preparar`).
        f'#!/usr/bin/env bash\n[ "$2" = daimon_host.datos ] && {{ echo "{repo}/datos"; exit 0; }}\n'
        f'printf "%s" "${{DAIMON_LLM_THINKING-<sin definir>}}" > "{visto}.tmp"\n'
        f'mv "{visto}.tmp" "{visto}"\n',
        encoding="utf-8",
    )
    python.chmod(0o755)
    _env_con(repo, punto_env)
    # Una casa propia: el `env_native.sh` de la máquina no entra en la prueba.
    casa = repo / "casa"
    (casa / "models" / "daimon").mkdir(parents=True)
    if nativo is not None:
        (casa / "models" / "daimon" / "env_native.sh").write_text(
            nativo, encoding="utf-8"
        )
    (repo / "main.gguf").touch()
    (repo / "mmproj.gguf").touch()
    if config is not None:
        (repo / ".daimon-runtime").mkdir(exist_ok=True)
        (repo / ".daimon-runtime" / "local-model.env").write_text(
            config, encoding="utf-8"
        )
    # `ss` falso: ningún puerto figura ocupado, ni por el Daimon real de la máquina.
    ss_dir = repo / "bin"
    ss_dir.mkdir(exist_ok=True)
    (ss_dir / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (ss_dir / "ss").chmod(0o755)
    env = {
        "HOME": str(casa),
        "PATH": f"{ss_dir}{os.pathsep}{os.environ['PATH']}",
        "DAIMON_LLAMA_BIN": str(espia),
        "DAIMON_LLM_GGUF": str(repo / "main.gguf"),
        "DAIMON_LLM_MMPROJ": str(repo / "mmproj.gguf"),
        "DAIMON_LLM_PROVIDER": "llama-server",
        # Un puerto donde no hay nadie: `start_one llm` vacía Ollama, y el de la máquina no se toca.
        "DAIMON_OLLAMA_URL": "http://127.0.0.1:9",
        # Relativa al repo de mentira: el lanzador rechaza los estados en /tmp.
        "DAIMON_SLOT_PATH": "slots",
        **(entorno or {}),
    }
    hecho = _bash_con_funciones(
        repo, f'cd "{repo}"; start_one llm; start_one host', env
    )
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr

    registro = repo / ".daimon-runtime" / "run" / "llm.log"
    limite = time.monotonic() + 10
    while time.monotonic() < limite:
        negado = registro.exists() and "ERROR" in registro.read_text(
            encoding="utf-8", errors="replace"
        )
        if visto.exists() and (args_llama.exists() or negado):
            break
        time.sleep(0.1)
    assert visto.exists(), (
        "el host de mentira no arrancó: " + hecho.stdout + hecho.stderr
    )
    args = (
        json.loads(args_llama.read_text(encoding="utf-8"))
        if args_llama.exists()
        else None
    )
    return args, visto.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("caso", "host", "arranca"),
    [
        ({}, "0", True),
        ({"config": "DAIMON_LLM_THINKING=agente\n"}, "agente", True),
        ({"config": 'DAIMON_LLM_THINKING="agente"\n'}, "agente", True),
        ({"config": "export DAIMON_LLM_THINKING=agente\n"}, "agente", True),
        ({"entorno": {"DAIMON_LLM_THINKING": "agente"}}, "agente", True),
        (
            {
                "config": "DAIMON_LLM_THINKING=0\n",
                "entorno": {"DAIMON_LLM_THINKING": "agente"},
            },
            "0",
            True,
        ),
        (
            {
                "config": "DAIMON_LLM_THINKING=agente\n",
                "entorno": {"DAIMON_LLM_THINKING": "0"},
            },
            "agente",
            True,
        ),
        ({"punto_env": "DAIMON_LLM_THINKING=agente\n"}, "0", True),
        ({"nativo": "DAIMON_LLM_THINKING=agente\n"}, "0", True),
        ({"entorno": {"DAIMON_LLM_THINKING": "1"}}, "1", True),
        ({"config": "DAIMON_LLM_THINKING=agent\n"}, "agent", False),
    ],
    ids=[
        "nada",
        "config",
        "config-con-comillas",
        "config-con-export",
        "entorno",
        "config-apaga-al-entorno",
        "config-prende-sobre-el-entorno",
        "punto-env-no-cuenta",
        "env-nativo-no-cuenta",
        "siempre",
        "modo-invalido",
    ],
)
def test_el_host_cree_agente_solo_si_llama_server_deja_pensar(
    repo_falso: Path, caso: dict, host: str, arranca: bool
) -> None:
    args, visto = _arranque_con_pensamiento(repo_falso, **caso)

    assert (args is not None) == arranca
    assert visto == host
    assert (visto == "agente") == _permite_pensar(args)


def _funcion_ps1(nombre: str) -> str:
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    inicio = ps1.index(f"function {nombre} {{")
    return ps1[inicio : ps1.index("\n}\n", inicio) + 3]


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize(
    ("config", "entorno", "host"),
    [
        (None, {}, "0"),
        ("DAIMON_LLM_THINKING=agente\n", {}, "agente"),
        ("DAIMON_CTX=8192\n  DAIMON_LLM_THINKING = 'agente'  \n", {}, "agente"),
        (None, {"DAIMON_LLM_THINKING": "agente"}, "agente"),
        ("DAIMON_LLM_THINKING=0\n", {"DAIMON_LLM_THINKING": "agente"}, "0"),
        ("DAIMON_LLM_THINKING=agente\n", {"DAIMON_LLM_THINKING": "0"}, "agente"),
        ("DAIMON_LLM_THINKING=\n", {"DAIMON_LLM_THINKING": "agente"}, "0"),
        (None, {"DAIMON_LLM_THINKING": "1"}, "1"),
    ],
    ids=[
        "nada",
        "config",
        "config-con-comillas",
        "entorno",
        "config-apaga",
        "config-prende",
        "config-vacio",
        "siempre",
    ],
)
def test_windows_resuelve_el_pensamiento_como_su_lanzador(
    tmp_path: Path, config: str | None, entorno: dict[str, str], host: str
) -> None:
    # `daimon.ps1` no se puede correr entero acá: se corre su función, y al lado
    # `start-llm.ps1` de verdad con un llama-server espía, bajo la misma configuración.
    (tmp_path / "scripts").mkdir()
    shutil.copy(ROOT / "scripts" / "start-llm.ps1", tmp_path / "scripts")
    espia = tmp_path / "llama-server"
    espia.write_text(
        # En Windows la plantilla va por el entorno (test_local_model_launchers.py, WINDOWS_SPY).
        "#!/usr/bin/env python3\nimport sys,json,os\n"
        "plantilla = os.environ.get('LLAMA_ARG_CHAT_TEMPLATE_KWARGS')\n"
        "print(json.dumps(sys.argv[1:] + (['--chat-template-kwargs', plantilla] if plantilla else [])))\n",
        encoding="utf-8",
    )
    espia.chmod(0o755)
    (tmp_path / "main.gguf").touch()
    (tmp_path / "mmproj.gguf").touch()
    archivo = tmp_path / "local-model.env"
    if config is not None:
        archivo.write_text(config, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(
        DAIMON_LOCAL_MODEL_CONFIG=str(archivo),
        DAIMON_LLAMA_BIN=str(espia),
        DAIMON_LLM_GGUF=str(tmp_path / "main.gguf"),
        DAIMON_LLM_MMPROJ=str(tmp_path / "mmproj.gguf"),
        **entorno,
    )
    lanzado = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(tmp_path / "scripts" / "start-llm.ps1")],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=True,
    )
    args = json.loads(
        [linea for linea in lanzado.stdout.splitlines() if linea.startswith("[")][-1]
    )
    guion = tmp_path / "resolver.ps1"
    guion.write_text(
        f"$repo = '{tmp_path}'\n{_funcion_ps1('Resolve-LlmThinking')}\nWrite-Output (Resolve-LlmThinking)\n",
        encoding="utf-8",
    )
    resuelto = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(guion)],
        env=env,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    assert resuelto == host
    assert (resuelto == "agente") == _permite_pensar(args)


def test_los_dos_lanzadores_le_pasan_el_pensamiento_al_host() -> None:
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    bloque_ps1 = ps1[ps1.index('            "host" {') :]
    bloque_ps1 = bloque_ps1[: bloque_ps1.index("Start-Background")]
    assert '$vars["DAIMON_LLM_THINKING"] = Resolve-LlmThinking' in bloque_ps1
    assert 'Write-Host ("  pensamiento del modelo: " + (Resolve-LlmThinking))' in ps1


# -- La visión local (12/11/2026): un enrutador de llama-server con GLM-OCR y Qwen3-VL --------

CMD_VISION = (
    "/x/llama-server --host 127.0.0.1 --port 8096 --models-preset /repo/.daimon-runtime/nucleo-models.ini "
    "--models-max 2"
)
# Lo que lanza el enrutador por cada modelo (sacado de un enrutador real): muere solo cuando el
# padre cierra su stdin, así que el patrón no tiene que reconocerlo.
CMD_VISION_HIJO = (
    "/x/llama-server --host 127.0.0.1 --image-max-tokens 512 --jinja --log-colors off "
    "--no-mmproj-offload --model /x/GLM-OCR-Q8_0.gguf --port 40965 --alias daimon-ocr"
)
CMD_LLM_ROUTER_FALSO = "llama-server --models-preset /x/otros.ini --port 9000"


def test_el_patron_del_modelo_no_mata_la_vision_ni_al_reves(repo_falso: Path) -> None:
    # «llama-server --model» también matchea «llama-server --models-preset»: por eso el enrutador de
    # la visión arranca con --host primero, y su patrón se ancla a su archivo de presets.
    vision = _pattern_of(repo_falso, "nucleo")
    llm = _pattern_of(repo_falso, "llm")
    assert _matchea(vision, CMD_VISION)
    assert _matchea(vision, f"bash {repo_falso}/scripts/start-nucleo.sh")
    assert not _matchea(llm, CMD_VISION)
    assert not _matchea(llm, CMD_VISION_HIJO)
    for otro in (CMD_LLM, CMD_HELPER, CMD_EMBED, CMD_VISION_HIJO, CMD_LLM_ROUTER_FALSO):
        assert not _matchea(vision, otro), otro


def test_la_vision_va_despues_del_modelo_solo_si_se_pide(repo_falso: Path) -> None:
    sin = _bash_con_funciones(repo_falso, 'echo "${SERVICES[@]}"').stdout.split()
    con = _bash_con_funciones(repo_falso, 'echo "${SERVICES[@]}"', {"DAIMON_LOCAL_NUCLEO": "1"}).stdout.split()
    assert "nucleo" not in sin
    assert con[: con.index("nucleo") + 1] == ["llm", "nucleo"]
    assert [s for s in con if s != "nucleo"] == sin
    _env_con(repo_falso, "DAIMON_LOCAL_NUCLEO=1\n")
    assert "núcleo local (charla y visión)" in _status(repo_falso)


def test_el_host_recibe_la_url_de_la_vision_en_su_puerto(repo_falso: Path) -> None:
    hecho = _bash_con_funciones(repo_falso, "port_of nucleo", {"DAIMON_NUCLEO_PORT": "8093"})
    assert hecho.stdout.strip() == "8093"
    texto = (repo_falso / "scripts" / "daimon").read_text(encoding="utf-8")
    assert 'export DAIMON_VISION_BASE_URL="${DAIMON_VISION_BASE_URL:-http://127.0.0.1:$(port_of nucleo)}"' in texto


# -- el núcleo local (12/11/2026) -------------------------------------------------------
# Con DAIMON_LOCAL_NUCLEO=1 la charla la da Gemma E2B en el procesador (scripts/start-nucleo.sh)
# y la placa es de Mellum todo el tiempo: el `llm` arranca con el perfil de código y el host
# le habla a cada uno en su puerto. Sin el núcleo, nada de esto cambia.

_VARS_DEL_HOST = (
    "DAIMON_LLM_BASE_URL", "DAIMON_LLM_MODEL", "DAIMON_LLM_PROVIDER", "DAIMON_LLM_THINKING",
    "DAIMON_CTX", "DAIMON_CODE_BASE_URL", "DAIMON_CODE_MODEL_CONFIG", "DAIMON_LOCAL_NUCLEO",
    "DAIMON_DATA_DIR",
)



def _arranque_con_nucleo(
    repo: Path, entorno: dict[str, str], nucleo_env: str = "", punto_env: str = ""
) -> tuple[list[str], dict]:
    """Arranca `llm` y `host` de mentira; devuelve los argumentos de llama-server y el entorno del host."""
    shutil.copy(ROOT / "scripts" / "start-llm.sh", repo / "scripts" / "start-llm.sh")
    args_llama = repo / "llama-args.json"
    espia = repo / "llama-server"
    espia.write_text(
        "#!/usr/bin/env python3\nimport json, os, sys\n"
        f'open("{args_llama}.tmp", "w").write(json.dumps(sys.argv[1:] + [f"nice={{os.nice(0)}}"]))\n'
        f'os.replace("{args_llama}.tmp", "{args_llama}")\n',
        encoding="utf-8",
    )
    espia.chmod(0o755)
    visto = repo / "host-env.json"
    python = repo / "services" / "host" / ".venv" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.write_text(
        "#!/usr/bin/env python3\nimport json, os, sys\n"
        # El lanzador le pide primero la carpeta de datos (`-m daimon_host.datos preparar`).
        f'if sys.argv[1:3] == ["-m", "daimon_host.datos"]:\n    print("{repo}/datos")\n    sys.exit(0)\n'
        f"claves = {list(_VARS_DEL_HOST)!r}\n"
        f'open("{visto}.tmp", "w").write(json.dumps({{k: os.environ.get(k) for k in claves}}))\n'
        f'os.replace("{visto}.tmp", "{visto}")\n',
        encoding="utf-8",
    )
    python.chmod(0o755)
    _env_con(repo, punto_env)
    casa = repo / "casa"
    (casa / "models" / "daimon").mkdir(parents=True, exist_ok=True)
    for nombre in ("gemma.gguf", "mmproj.gguf", "mellum.gguf"):
        (repo / nombre).touch()
    runtime = repo / ".daimon-runtime"
    runtime.mkdir(exist_ok=True)
    (runtime / "local-model.env").write_text(
        f"DAIMON_LLM_GGUF={repo / 'gemma.gguf'}\nDAIMON_LLM_MMPROJ={repo / 'mmproj.gguf'}\n"
        "DAIMON_LLM_ALIAS=gemma4-e4b\nDAIMON_CTX=16384\nDAIMON_LLM_THINKING=agente\n",
        encoding="utf-8",
    )
    (runtime / "local-model.codigo.env").write_text(
        f"DAIMON_LLM_GGUF={repo / 'mellum.gguf'}\nDAIMON_LLM_MMPROJ=none\n"
        "DAIMON_LLM_ALIAS=mellum2.1\nDAIMON_CTX=32768\nDAIMON_LLM_THINKING=1\n",
        encoding="utf-8",
    )
    if nucleo_env:
        (runtime / "nucleo.env").write_text(nucleo_env, encoding="utf-8")
    ss_dir = repo / "bin"
    ss_dir.mkdir(exist_ok=True)
    (ss_dir / "ss").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    (ss_dir / "ss").chmod(0o755)
    env = {
        "HOME": str(casa),
        "PATH": f"{ss_dir}{os.pathsep}{os.environ['PATH']}",
        "DAIMON_LLAMA_BIN": str(espia),
        "DAIMON_LLM_PROVIDER": "llama-server",
        "DAIMON_OLLAMA_URL": "http://127.0.0.1:9",
        "DAIMON_SLOT_PATH": "slots",
        **entorno,
    }
    hecho = _bash_con_funciones(repo, f'cd "{repo}"; start_one llm; start_one host', env)
    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    limite = time.monotonic() + 10
    while time.monotonic() < limite and not (visto.exists() and args_llama.exists()):
        time.sleep(0.1)
    assert visto.exists() and args_llama.exists(), (
        hecho.stdout + hecho.stderr + (runtime / "run" / "llm.log").read_text(errors="replace")
    )
    return json.loads(args_llama.read_text()), json.loads(visto.read_text())


def _modelo_de(args: list[str]) -> str:
    return Path(args[args.index("--model") + 1]).name


def test_con_el_nucleo_la_placa_es_de_mellum_y_la_charla_del_nucleo(repo_falso: Path) -> None:
    args, host = _arranque_con_nucleo(repo_falso, {"DAIMON_LOCAL_NUCLEO": "1"})

    assert _modelo_de(args) == "mellum.gguf"
    # La charla le gana el procesador: Mellum con hilos que duermen y prioridad baja.
    assert args[args.index("--poll") + 1] == "0"
    assert args[-1] == f"nice={min(19, os.nice(0) + 10)}"
    assert host["DAIMON_LLM_BASE_URL"] == "http://127.0.0.1:8096/v1"
    assert host["DAIMON_LLM_MODEL"] == "daimon-charla"
    assert host["DAIMON_LLM_PROVIDER"] == "llama-server"
    # Gemma E2B no piensa en el núcleo, aunque el perfil de siempre diga «agente».
    assert host["DAIMON_LLM_THINKING"] == "0"
    assert host["DAIMON_CTX"] == "8192"
    assert host["DAIMON_CODE_BASE_URL"] == "http://127.0.0.1:8095/v1"
    # El host sabe que hay núcleo (lo hereda, del entorno o del .env): el selector no deja apagar a
    # Mellum eligiendo Ollama.
    assert host["DAIMON_LOCAL_NUCLEO"] == "1"
    assert host["DAIMON_CODE_MODEL_CONFIG"] == str(repo_falso / ".daimon-runtime" / "local-model.codigo.env")


def test_con_el_nucleo_la_ventana_de_la_charla_sale_de_su_config(repo_falso: Path) -> None:
    _, host = _arranque_con_nucleo(
        repo_falso, {"DAIMON_LOCAL_NUCLEO": "1", "DAIMON_NUCLEO_PORT": "8093"}, "DAIMON_CHARLA_CTX=4096\n"
    )

    assert host["DAIMON_CTX"] == "4096"
    assert host["DAIMON_LLM_BASE_URL"] == "http://127.0.0.1:8093/v1"


def test_sin_el_nucleo_todo_sigue_como_antes(repo_falso: Path) -> None:
    args, host = _arranque_con_nucleo(repo_falso, {})

    assert _modelo_de(args) == "gemma.gguf"
    assert "--poll" not in args and args[-1] == f"nice={os.nice(0)}"
    # Sin el núcleo el host le habla al modelo de `local-model.env`, por su alias y en su puerto:
    # una instalación nueva no tiene el `env_native.sh` que antes traía esos dos datos.
    assert host["DAIMON_LLM_MODEL"] == "gemma4-e4b" and host["DAIMON_LLM_BASE_URL"] == "http://127.0.0.1:8095"
    assert host["DAIMON_CODE_BASE_URL"] is None
    assert host["DAIMON_CTX"] == "16384" and host["DAIMON_LLM_THINKING"] == "agente"
    # El host arranca con la carpeta de datos que resolvió el módulo, no con otra.
    assert host["DAIMON_DATA_DIR"] == f"{repo_falso}/datos"


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize(
    ("config", "entorno", "ventana"),
    [(None, {}, "8192"), ("DAIMON_CHARLA_CTX=4096\n", {}, "4096"), ("DAIMON_CHARLA_CTX=4096\n", {"DAIMON_CHARLA_CTX": "2048"}, "2048")],
    ids=["nada", "config", "entorno-manda"],
)
def test_windows_resuelve_la_ventana_de_la_charla_como_el_bash(
    tmp_path: Path, config: str | None, entorno: dict[str, str], ventana: str
) -> None:
    if config is not None:
        (tmp_path / ".daimon-runtime").mkdir()
        (tmp_path / ".daimon-runtime" / "nucleo.env").write_text(config, encoding="utf-8")
    guion = tmp_path / "resolver.ps1"
    guion.write_text(
        f"$repo = '{tmp_path}'\n{_funcion_ps1('Resolve-CharlaCtx')}\nWrite-Output (Resolve-CharlaCtx)\n",
        encoding="utf-8",
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(entorno)
    hecho = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(guion)], env=env, capture_output=True, text=True, check=True
    )
    assert hecho.stdout.strip() == ventana


def test_los_dos_lanzadores_le_dan_al_host_lo_mismo_con_el_nucleo() -> None:
    bash = LAUNCHER.read_text(encoding="utf-8")
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    bloque_bash = bash[bash.index("if nucleo_on; then"):]
    bloque_bash = bloque_bash[: bloque_bash.index("\n        fi\n")]
    bloque_ps1 = ps1[ps1.index("if (Test-NucleoOn) {"):]
    bloque_ps1 = bloque_ps1[: bloque_ps1.index("\n                }\n")]
    del_bash = set(re.findall(r"export (DAIMON_[A-Z_]+)=", bloque_bash))
    del_ps1 = set(re.findall(r'\$vars\["(DAIMON_[A-Z_]+)"\]', bloque_ps1))
    assert del_bash == del_ps1 and len(del_bash) == 7
    assert 'DAIMON_LLM_MODEL=daimon-charla' in bloque_bash and '"daimon-charla"' in bloque_ps1
    # Y el `llm` arranca con el perfil de código en los dos.
    assert 'DAIMON_LOCAL_MODEL_CONFIG="$(code_model_config)"' in bash
    assert '$llmVars["DAIMON_LOCAL_MODEL_CONFIG"] = $codigo' in ps1


def test_el_estado_dice_lo_que_recibe_el_host_con_el_nucleo(repo_falso: Path) -> None:
    # Con el núcleo, «ventana del modelo: 16384» era una señal falsa: el host charla con 8192.
    salida = _status(repo_falso, {"DAIMON_LOCAL_NUCLEO": "1"})
    assert "ventana de la charla: 8192" in salida and "ventana del modelo" not in salida
    # Puertos de prueba (entorno_aislado): el núcleo en 8096 y el llm en 8095.
    assert "charla daimon-charla en :8096" in salida and "modelo de código: fijo en :8095" in salida
    assert "ventana del modelo: 16384" in _status(repo_falso)


def test_con_el_nucleo_nice_y_poll_se_pueden_pisar_en_el_env(repo_falso: Path) -> None:
    # La guía lo promete; antes en Linux sólo valía el entorno del proceso (/optimus, 12/11).
    args, _ = _arranque_con_nucleo(
        repo_falso, {"DAIMON_LOCAL_NUCLEO": "1"}, punto_env="DAIMON_LLM_NICE=5\nDAIMON_LLM_POLL=10\n"
    )
    assert args[args.index("--poll") + 1] == "10"
    assert args[-1] == f"nice={min(19, os.nice(0) + 5)}"


def _patron_ps1(servicio: str) -> str:
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    return re.search(rf'"{servicio}"\s+\{{ return \'([^\']+)\' \}}', ps1).group(1)


def test_en_windows_el_patron_del_llm_no_atrapa_al_nucleo() -> None:
    # Con `.*--model` también caían el enrutador (`--models-preset`) y sus hijos: `down llm` los mataba.
    llm = re.compile(_patron_ps1("llm"))
    exe = r'"C:\\Daimon\\llama-server.exe"'
    assert llm.search(f"{exe} --model C:\\m\\mellum.gguf --host 127.0.0.1 --port 8000")
    assert llm.search("powershell -File C:\\Daimon\\scripts\\start-llm.ps1")
    enrutador = f"{exe} --host 127.0.0.1 --port 8005 --models-preset C:\\r\\nucleo-models.ini --models-max 3"
    hijo = f"{exe} --chat-template-kwargs {{}} --host 127.0.0.1 --port 51234 --model C:\\m\\gemma-e2b.gguf"
    assert not llm.search(enrutador) and not llm.search(hijo)
    assert re.search(_patron_ps1("nucleo"), enrutador)


# --- De quién es un host: carpeta y puerto, no sólo el nombre del proceso -------------------------


def _proceso_falso(
    argv0: str, carpeta: Path, entorno: dict[str, str]
) -> subprocess.Popen:
    """Un `sleep` que en /proc se ve como `argv0`, corriendo en `carpeta` con ese entorno."""
    carpeta.mkdir(parents=True, exist_ok=True)
    return subprocess.Popen(
        [argv0, "60"],
        executable=shutil.which("sleep"),
        cwd=carpeta,
        env={"PATH": os.environ["PATH"], **entorno},
    )


def _pids_of(repo: Path, svc: str) -> set[int]:
    # El código de salida de `pids_of` es el de su última comparación: no dice nada.
    hecho = _bash_con_funciones(repo, f"pids_of {svc}")
    return {int(pid) for pid in hecho.stdout.split()}


def test_apagar_no_toca_el_host_de_otra_carpeta_ni_el_de_otro_puerto(
    repo_falso: Path, tmp_path_factory
) -> None:
    # 25/11: `daimon down` en main apagó también el host de rama de otra sesión, que corre el
    # binario de esta carpeta en otro puerto, y habría apagado el de cualquier otro clon.
    otro = tmp_path_factory.mktemp("otro-clon")
    host_rs, python = (
        "./target/release/host-rs",
        ".venv/bin/python -u -m daimon_host.server",
    )
    procesos = {
        "rs propio": _proceso_falso(
            host_rs, repo_falso / "services" / "host-rs", {"DAIMON_HOST_PORT": "8098"}
        ),
        "rs de rama": _proceso_falso(
            host_rs, repo_falso / "services" / "host-rs", {"DAIMON_HOST_PORT": "8190"}
        ),
        "rs de otro clon": _proceso_falso(
            host_rs, otro / "services" / "host-rs", {"DAIMON_HOST_PORT": "8098"}
        ),
        "rs sin puerto": _proceso_falso(
            host_rs, repo_falso / "services" / "host-rs", {}
        ),
        "py propio": _proceso_falso(
            python,
            repo_falso / "services" / "host",
            {"DAIMON_HOST_PYTHON_PORT": "8097"},
        ),
        "py de rama": _proceso_falso(
            python, otro / "services" / "host", {"DAIMON_HOST_PYTHON_PORT": "8093"}
        ),
    }
    try:
        pid = {nombre: proceso.pid for nombre, proceso in procesos.items()}
        todos = set(pid.values())
        assert _pids_of(repo_falso, "hostrs") & todos == {
            pid["rs propio"],
            pid["rs sin puerto"],
        }
        assert _pids_of(repo_falso, "host") & todos == {pid["py propio"]}
        # Y el aviso sabe decir que el vecino es otro Daimon, con su carpeta.
        vecino = _bash_con_funciones(
            repo_falso, f"other_daimon_dir hostrs {pid['rs de otro clon']}"
        )
        assert vecino.stdout.strip() == str(otro)
    finally:
        for proceso in procesos.values():
            proceso.kill()
            proceso.wait()


def test_el_shell_de_otro_clon_se_reconoce_como_otro_daimon(
    repo_falso: Path, tmp_path: Path
) -> None:
    preview = "node /home/alguien/daimon/apps/shell/node_modules/.bin/../vite/bin/vite.js preview --port 5273"
    proceso = _proceso_falso(preview, tmp_path / "x", {})
    ajeno = _proceso_falso("python3 -m http.server 5273", tmp_path / "y", {})
    try:
        vecino = _bash_con_funciones(
            repo_falso, f"other_daimon_dir shell {proceso.pid}"
        )
        assert vecino.stdout.strip() == "/home/alguien/daimon"
        # Un proceso cualquiera en el puerto sigue siendo ajeno, sin carpeta que nombrar.
        nada = _bash_con_funciones(repo_falso, f"other_daimon_dir shell {ajeno.pid}")
        assert nada.returncode != 0 and nada.stdout.strip() == ""
    finally:
        for p in (proceso, ajeno):
            p.kill()
            p.wait()


# --- La carpeta de datos: el lanzador la prepara antes de arrancar el host -----------------------


def _python_falso(repo: Path, cuerpo: str) -> None:
    """El python del venv del host, reemplazado por un guion que anota cómo lo llamaron."""
    binario = repo / "services" / "host" / ".venv" / "bin" / "python"
    binario.parent.mkdir(parents=True, exist_ok=True)
    binario.write_text(
        "#!/usr/bin/env bash\n"
        f'echo "args=$* datos=${{DAIMON_DATA_DIR:-}} cwd=$PWD" >> "{repo}/python.log"\n' + cuerpo,
        encoding="utf-8",
    )
    binario.chmod(0o755)


def test_el_lanzador_prepara_los_datos_con_el_modulo_del_host(repo_falso: Path) -> None:
    _env_con(repo_falso, "DAIMON_HOST_PORT=8180\n")
    _python_falso(repo_falso, 'echo "  datos mudados de A a B" >&2\necho "/home/alguien/.local/share/daimon"\n')
    hecho = _bash_con_funciones(repo_falso, "prepare_data_dir")
    assert hecho.returncode == 0, hecho.stderr
    # Por la salida estándar va sólo la carpeta; lo que contó la mudanza, a la vista de la persona.
    assert hecho.stdout.strip() == "/home/alguien/.local/share/daimon"
    assert "datos mudados de A a B" in hecho.stderr
    llamada = (repo_falso / "python.log").read_text(encoding="utf-8")
    assert f"args=-m daimon_host.datos preparar --env-file {repo_falso}/services/host/.env" in llamada
    assert f"cwd={repo_falso}/services/host" in llamada
    assert "datos= " in llamada  # sin DAIMON_DATA_DIR pedido, decide el módulo


def test_el_lanzador_respeta_la_carpeta_de_datos_pedida_en_el_env_o_en_el_entorno(repo_falso: Path) -> None:
    _python_falso(repo_falso, 'echo "$DAIMON_DATA_DIR"\n')
    _env_con(repo_falso, "DAIMON_DATA_DIR=/desde/el/env\n")
    assert _bash_con_funciones(repo_falso, "prepare_data_dir").stdout.strip() == "/desde/el/env"
    del_entorno = _bash_con_funciones(repo_falso, "prepare_data_dir", {"DAIMON_DATA_DIR": "/desde/el/entorno"})
    assert del_entorno.stdout.strip() == "/desde/el/entorno"


def test_si_la_mudanza_falla_el_lanzador_no_da_carpeta_y_lo_dice(repo_falso: Path) -> None:
    _env_con(repo_falso, "")
    # Aunque el módulo llegue a imprimir algo antes de fallar, eso no es una carpeta.
    _python_falso(
        repo_falso, 'echo "ERROR: no se pudieron mudar los datos a /x: base rota" >&2\necho "/a-medias"\nexit 1\n'
    )
    hecho = _bash_con_funciones(repo_falso, "prepare_data_dir")
    assert hecho.returncode != 0
    assert hecho.stdout.strip() == ""
    assert "base rota" in hecho.stderr
    assert "host-python NO arranca" in hecho.stderr


def test_el_host_arranca_con_la_carpeta_de_datos_preparada_antes_de_leer_el_env() -> None:
    # El orden importa: la mudanza le saca al `.env` la ruta vieja de la base del núcleo, y si el
    # `.env` ya se hubiera leído el host abriría la base de adentro del clon.
    texto = LAUNCHER.read_text(encoding="utf-8")
    bloque = texto[texto.index('      ( pensamiento="$(resolve_llm_thinking)"') :]
    bloque = bloque[: bloque.index("daimon_host.server")]
    assert bloque.index('datos="$(prepare_data_dir)" || exit 1') < bloque.index("set -a && . ./.env")
    assert 'export DAIMON_DATA_DIR="$datos"' in bloque
    ps1 = (ROOT / "scripts" / "daimon.ps1").read_text(encoding="utf-8")
    bloque_ps1 = ps1[ps1.index('            "host" {') :]
    bloque_ps1 = bloque_ps1[: bloque_ps1.index("daimon_host.server")]
    assert bloque_ps1.index("Get-PreparedDataDir $py") < bloque_ps1.index("$vars = Get-EnvFileValues")
    assert '$vars["DAIMON_DATA_DIR"] = $datos' in bloque_ps1


@pytest.mark.skipif(shutil.which("pwsh") is None, reason="sin PowerShell")
@pytest.mark.parametrize(
    ("codigo", "esperado", "previo"),
    [(0, "C:/Users/a/AppData/Local/Daimon", ""), (1, "", ""), (0, "C:/Users/a/AppData/Local/Daimon", "E:/antes")],
    ids=["bien", "falla", "con-la-variable-ya-puesta"],
)
def test_en_windows_el_lanzador_prepara_los_datos_igual(
    tmp_path: Path, codigo: int, esperado: str, previo: str
) -> None:
    (tmp_path / "services" / "host").mkdir(parents=True)
    (tmp_path / "run").mkdir()
    # Un ejecutable de verdad (no un `.ps1`): la redirección `2>` del lanzador es la de un programa.
    python = tmp_path / "python-falso"
    python.write_text(
        "#!/usr/bin/env bash\n"
        'echo "args=$* datos=${DAIMON_DATA_DIR:-}" >> "$PRUEBA_RAIZ/python.log"\n'
        'echo "  datos mudados de A a B" >&2\n'
        # Si falla, lo que haya llegado a imprimir no es una carpeta.
        'echo "C:/Users/a/AppData/Local/Daimon"\n'
        f"exit {codigo}\n",
        encoding="utf-8",
    )
    python.chmod(0o755)
    guion = tmp_path / "preparar.ps1"
    guion.write_text(
        f"$repo = '{tmp_path}'\n$run = '{tmp_path / 'run'}'\n$envFile = '{tmp_path / 'services' / 'host' / '.env'}'\n"
        "function Get-ScopedEnv { param([string]$Clave, [string]$Defecto) return $env:PRUEBA_DATOS }\n"
        f"{_funcion_ps1('Invoke-DataDir')}\n{_funcion_ps1('Get-PreparedDataDir')}\n"
        f"Write-Output ('carpeta=' + (Get-PreparedDataDir '{python}'))\n"
        "Write-Output ('despues=' + $env:DAIMON_DATA_DIR)\n",
        encoding="utf-8",
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(PRUEBA_RAIZ=str(tmp_path), PRUEBA_DATOS="D:/mis-datos")
    if previo:
        env["DAIMON_DATA_DIR"] = previo
    hecho = subprocess.run(
        ["pwsh", "-NoProfile", "-File", str(guion)], env=env, capture_output=True, text=True, check=True
    )
    assert f"carpeta={esperado}\n" in hecho.stdout
    # Lo que contó la mudanza se le muestra a la persona, y el entorno del lanzador queda como estaba.
    assert "datos mudados de A a B" in hecho.stdout
    assert f"despues={previo}\n" in hecho.stdout
    llamada = (tmp_path / "python.log").read_text(encoding="utf-8")
    assert "args=-m daimon_host.datos preparar --env-file" in llamada
    assert "datos=D:/mis-datos" in llamada


def test_sin_el_nucleo_el_alias_del_perfil_le_gana_al_archivo_heredado(repo_falso: Path) -> None:
    # Al cambiar de modelo desde la app se reescribe `local-model.env`; el `env_native.sh` armado a
    # mano queda nombrando al modelo anterior, y el host pediría un modelo que ya no se sirve.
    heredado = repo_falso / "casa" / "models" / "daimon"
    heredado.mkdir(parents=True)
    (heredado / "env_native.sh").write_text(
        'export DAIMON_LLM_MODEL="qwen3-vl"\nexport DAIMON_LLM_BASE_URL="http://127.0.0.1:8000"\n', encoding="utf-8"
    )
    _args, host = _arranque_con_nucleo(repo_falso, {})
    assert host["DAIMON_LLM_MODEL"] == "gemma4-e4b"
    # Con el núcleo prendido nada de esto aplica: la charla es la del núcleo.


def test_pids_de_los_wrappers_solo_toma_los_de_este_clon(repo_falso: Path, tmp_path: Path) -> None:
    # Un start-llm.sh o start-nucleo.sh de OTRO checkout no es de este lanzador: `stop-one` y
    # `restart-one` lo matarían. El wrapper se ancla a la carpeta del repo, igual que `traje` y `shell`.
    ajeno_llm = _proceso_falso("/otro/clon/scripts/start-llm.sh", tmp_path / "a", {})
    propio_llm = _proceso_falso(str(repo_falso / "scripts" / "start-llm.sh"), tmp_path / "b", {})
    ajeno_nuc = _proceso_falso("/otro/clon/scripts/start-nucleo.sh", tmp_path / "c", {})
    propio_nuc = _proceso_falso(str(repo_falso / "scripts" / "start-nucleo.sh"), tmp_path / "d", {})
    procesos = [ajeno_llm, propio_llm, ajeno_nuc, propio_nuc]
    try:
        time.sleep(0.5)  # hasta que el exec se vea en /proc
        llm = _bash_con_funciones(repo_falso, "pids_of llm").stdout.split()
        nucleo = _bash_con_funciones(repo_falso, "pids_of nucleo").stdout.split()
        assert str(propio_llm.pid) in llm and str(ajeno_llm.pid) not in llm, llm
        assert str(propio_nuc.pid) in nucleo and str(ajeno_nuc.pid) not in nucleo, nucleo
    finally:
        for proceso in procesos:
            proceso.kill()


# --- la app instalada con el .deb y dos Daimon en la misma máquina --------------------------------


def test_la_app_instalada_no_levanta_el_shell_y_el_clon_si(repo_falso: Path) -> None:
    servicios = 'echo "${SERVICES[*]}"'
    assert "shell" in _bash_con_funciones(repo_falso, servicios).stdout.split()
    (repo_falso / "PAQUETE").touch()
    instalada = _bash_con_funciones(repo_falso, servicios).stdout.split()
    assert "shell" not in instalada
    assert {"host", "hostrs", "voice", "whisper"} <= set(instalada)


def test_la_voz_y_el_oido_usan_el_puerto_del_env_y_la_voz_de_otro_daimon_no_es_mia(repo_falso: Path) -> None:
    assert (_default_de_puerto(repo_falso, "voice"), _default_de_puerto(repo_falso, "whisper")) == ("7869", "8001")
    _env_con(repo_falso, "DAIMON_VOICE_PORT=17869\nDAIMON_WHISPER_PORT=18001\n")
    assert (_default_de_puerto(repo_falso, "voice"), _default_de_puerto(repo_falso, "whisper")) == ("17869", "18001")

    ajena = subprocess.Popen(
        ["bash", "-c", "exec -a local_voice_server sleep 60"], env={"PATH": os.environ["PATH"], "DAIMON_VOICE_PORT": "39171"}
    )
    try:
        limite = time.monotonic() + 5
        while b"local_voice_server" not in Path(f"/proc/{ajena.pid}/cmdline").read_bytes():
            assert time.monotonic() < limite
            time.sleep(0.02)
        mias = _bash_con_funciones(repo_falso, "pids_of voice", {"DAIMON_VOICE_PORT": "39172"}).stdout.split()
        assert str(ajena.pid) not in mias
        suyas = _bash_con_funciones(repo_falso, "pids_of voice", {"DAIMON_VOICE_PORT": "39171"}).stdout.split()
        assert str(ajena.pid) in suyas
    finally:
        ajena.kill()
        ajena.wait()
