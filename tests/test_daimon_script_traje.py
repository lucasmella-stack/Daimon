"""Tests del enganche del traje en `scripts/daimon`.

Corren el lanzador copiado a un repo temporal, con un `daimon-traje` falso y
motores falsos. Los puertos salen del rango de prueba (8095–8099): en esta
máquina el llama-server real vive en :8000 y el núcleo en :8005, y un test que
tocara esos puertos mataría el Daimon del autor. Por eso todo lo que se mata en
estos tests es un proceso que el propio test levantó, y se mata por PID.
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

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = ROOT / "scripts" / "daimon"

PUERTO_LLM = 8095
PUERTO_NUCLEO = 8096

ARGV_LLM = f"llama-server --model falso --port {PUERTO_LLM}"
ARGV_NUCLEO = f"llama-server --models-preset /falso/nucleo-models.ini --port {PUERTO_NUCLEO}"


# --- Repo temporal, traje falso y motores falsos ------------------------------


@pytest.fixture()
def repo(tmp_path: Path):
    (tmp_path / "scripts").mkdir()
    shutil.copy(LAUNCHER, tmp_path / "scripts" / "daimon")
    (tmp_path / "services" / "host").mkdir(parents=True)
    # Con el .env presente, `up` no corre setup-workbench.py.
    (tmp_path / "services" / "host" / ".env").write_text(
        "DAIMON_HOST_PORT=8098\nDAIMON_HOST_PYTHON_PORT=8097\n", encoding="utf-8"
    )
    vivos: list[subprocess.Popen] = []
    yield tmp_path
    for proc in vivos:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=10)
    # Lo que relanzó el lanzador no lo tenemos como Popen: se busca por puerto y
    # sólo se mata si su línea de comando es la falsa de este test.
    for puerto in (PUERTO_LLM, PUERTO_NUCLEO):
        _matar_escuchas_falsas(puerto)


def _matar_escuchas_falsas(puerto: int) -> None:
    salida = subprocess.run(["ss", "-tlnp"], capture_output=True, text=True).stdout
    for linea in salida.splitlines():
        if f":{puerto} " not in linea:
            continue
        pid = re.search(r"pid=(\d+)", linea)
        if not pid:
            continue
        try:
            cmd = Path(f"/proc/{pid.group(1)}/cmdline").read_bytes().decode(errors="replace")
        except OSError:
            continue
        if "falso" in cmd:
            os.kill(int(pid.group(1)), signal.SIGTERM)


def _daimon(repo: Path, *args: str, servicios: str | None = "ninguno", **extra: str):
    """Corre `scripts/daimon`. Con `servicios=ninguno` no arranca ningún motor real."""
    from daimon_aislado import entorno_aislado, verificar_aislado

    # La carga de la máquina no decide los tests: el umbral va alto salvo que el test lo pida.
    extra.setdefault("DAIMON_TRAJE_CARGA_MAX", "1000")
    env = entorno_aislado(repo, **extra)
    if servicios is not None:
        env["DAIMON_SERVICES"] = servicios
    verificar_aislado(env, repo)
    return subprocess.run(
        ["bash", str(repo / "scripts" / "daimon"), *args],
        capture_output=True,
        text=True,
        timeout=180,
        env=env,
    )


def _traje_falso(
    repo: Path,
    *,
    calibrado: bool = False,
    huella_cambio: bool = False,
    puede_subir: tuple[str, ...] = (),
    vigilar_vive: bool = False,
) -> Path:
    """Un `daimon-traje` de mentira: anota cada llamada y responde `estado` según una marca."""
    binario = repo / "services" / "host-rs" / "target" / "release" / "daimon-traje"
    binario.parent.mkdir(parents=True, exist_ok=True)
    marcas = repo / "marcas"
    marcas.mkdir(exist_ok=True)
    base = {
        "huella_cambio": huella_cambio,
        "puede_subir": list(puede_subir),
        "sin_marca": [],
        "perfil": None,
        "cambiaria": None,
        "aviso": None,
    }
    (marcas / "estado-calibrado.json").write_text(json.dumps({**base, "calibrado": True}))
    (marcas / "estado-sin-perfil.json").write_text(json.dumps({**base, "calibrado": False}))
    if calibrado:
        (marcas / "calibrado").touch()
    vigilar = "trap 'exit 0' TERM; while true; do sleep 1; done" if vigilar_vive else "exit 0"
    binario.write_text(
        f"""#!/usr/bin/env bash
MARCAS="{marcas}"
echo "$*" >> "$MARCAS/llamadas.log"
case "$1" in
  estado)
    if [ -f "$MARCAS/calibrado" ]; then cat "$MARCAS/estado-calibrado.json"; else cat "$MARCAS/estado-sin-perfil.json"; fi ;;
  calibrar) touch "$MARCAS/calibrado" ;;
  vigilar) {vigilar} ;;
esac
""",
        encoding="utf-8",
    )
    binario.chmod(0o755)
    return binario


def _llamadas(repo: Path) -> list[str]:
    ruta = repo / "marcas" / "llamadas.log"
    return ruta.read_text(encoding="utf-8").splitlines() if ruta.exists() else []


def _motor_falso(repo: Path, svc: str) -> Path:
    """El start-llm.sh o start-nucleo.sh de mentira: un `exec` que se hace pasar por el motor."""
    nombre = "start-llm.sh" if svc == "llm" else "start-nucleo.sh"
    argv0, puerto = (ARGV_LLM, PUERTO_LLM) if svc == "llm" else (ARGV_NUCLEO, PUERTO_NUCLEO)
    script = repo / "scripts" / nombre
    script.write_text(
        f'#!/usr/bin/env bash\nexec -a "{argv0}" python3 -m http.server {puerto} --bind 127.0.0.1\n',
        encoding="utf-8",
    )
    return script


def _motor_vivo(repo: Path, svc: str) -> subprocess.Popen:
    proc = subprocess.Popen(
        ["bash", str(_motor_falso(repo, svc))],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    _espera(PUERTO_LLM if svc == "llm" else PUERTO_NUCLEO, True)
    return proc


def _escucha(puerto: int) -> bool:
    return f":{puerto} " in subprocess.run(["ss", "-tln"], capture_output=True, text=True).stdout


def _espera(puerto: int, debe_escuchar: bool, segundos: float = 15) -> None:
    limite = time.time() + segundos
    while time.time() < limite:
        if _escucha(puerto) == debe_escuchar:
            return
        time.sleep(0.2)


# --- restart-one y stop-one ---------------------------------------------------


def test_restart_one_acepta_llm(repo: Path) -> None:
    """Antes `restart-one` sólo aceptaba whisper: el vigía no podía reiniciar el modelo."""
    viejo = _motor_vivo(repo, "llm")

    hecho = _daimon(repo, "restart-one", "llm")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "sólo sabe reiniciar" not in hecho.stdout + hecho.stderr
    assert viejo.poll() is not None, "el llama-server viejo tenía que morir por PID"
    assert _escucha(PUERTO_LLM), "el llm nuevo tiene que quedar escuchando"


def test_restart_one_acepta_nucleo(repo: Path) -> None:
    viejo = _motor_vivo(repo, "nucleo")

    hecho = _daimon(repo, "restart-one", "nucleo")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert viejo.poll() is not None
    assert _escucha(PUERTO_NUCLEO)


@pytest.mark.parametrize("svc", ["llm", "nucleo"])
def test_stop_one_para_el_motor_y_libera_el_puerto(repo: Path, svc: str) -> None:
    puerto = PUERTO_LLM if svc == "llm" else PUERTO_NUCLEO
    motor = _motor_vivo(repo, svc)

    hecho = _daimon(repo, "stop-one", svc)

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert motor.poll() is not None
    assert not _escucha(puerto)


def test_stop_one_rechaza_otros_roles(repo: Path) -> None:
    hecho = _daimon(repo, "stop-one", "hostrs")
    assert hecho.returncode != 0


# --- up: calibración en frío, recalibración parcial, vigía --------------------


def test_up_calibra_sin_perfil(repo: Path) -> None:
    _traje_falso(repo, calibrado=False)

    hecho = _daimon(repo, "up")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    llamadas = _llamadas(repo)
    frios = [linea for linea in llamadas if linea.startswith("calibrar")]
    assert len(frios) == 1, llamadas
    assert "--papel" not in frios[0], "sin perfil se calibra todo, no por papel"
    assert "--puede-bajar" not in frios[0], "`up` no baja modelos"
    assert (repo / "marcas" / "calibrado").exists()
    # El vigía arranca después de calibrar: se espera a que deje su rastro.
    limite = time.time() + 8
    while time.time() < limite and not any(linea.startswith("vigilar") for linea in _llamadas(repo)):
        time.sleep(0.2)
    assert any(linea.startswith("vigilar") for linea in _llamadas(repo)), _llamadas(repo)


def test_up_calibra_en_frio_si_cambio_el_equipo(repo: Path) -> None:
    _traje_falso(repo, calibrado=True, huella_cambio=True)

    _daimon(repo, "up")

    frios = [linea for linea in _llamadas(repo) if linea.startswith("calibrar")]
    assert len(frios) == 1 and "--papel" not in frios[0], _llamadas(repo)


def test_up_recalibra_solo_los_que_pueden_subir(repo: Path) -> None:
    _traje_falso(repo, calibrado=True, huella_cambio=False, puede_subir=("charla",))

    hecho = _daimon(repo, "up")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    calibraciones = [linea for linea in _llamadas(repo) if linea.startswith("calibrar")]
    assert len(calibraciones) == 1, calibraciones
    assert "--papel charla" in calibraciones[0]
    assert "--papel codigo" not in calibraciones[0]
    assert "--puede-bajar" not in calibraciones[0]


def test_up_sin_memoria_no_calibra_y_sigue(repo: Path) -> None:
    _traje_falso(repo, calibrado=False)

    hecho = _daimon(repo, "up", DAIMON_TRAJE_MEM_MINIMA_KB="999999999999")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "traje: no calibro, poca memoria libre" in hecho.stdout
    assert not any(linea.startswith("calibrar") for linea in _llamadas(repo))


def test_up_sin_binario_lo_dice_y_sigue(repo: Path) -> None:
    hecho = _daimon(repo, "up")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "traje: sin compilar" in hecho.stdout


def test_down_para_el_vigia_por_pid(repo: Path) -> None:
    _traje_falso(repo, calibrado=True, vigilar_vive=True)
    vigia = subprocess.Popen(
        [str(repo / "services" / "host-rs" / "target" / "release" / "daimon-traje"), "vigilar", "--config", "x"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        time.sleep(0.5)
        hecho = _daimon(repo, "down")
        assert hecho.returncode == 0, hecho.stdout + hecho.stderr
        assert vigia.wait(timeout=10) is not None
        assert vigia.poll() is not None
    finally:
        if vigia.poll() is None:
            vigia.kill()


# --- status y código apagado --------------------------------------------------


def test_status_linea_traje(repo: Path) -> None:
    """Sin perfil: «sin calibrar». Con perfil y vigía: «vigilando» con la fecha y las acciones de hoy."""
    _traje_falso(repo, calibrado=False)
    assert "traje: sin calibrar" in _daimon(repo, "status").stdout

    _traje_falso(repo, calibrado=True, vigilar_vive=True)
    cfg = repo / ".daimon-runtime"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "perfil-maquina.json").write_text("{}", encoding="utf-8")
    (cfg / "traje.log").write_text(
        json.dumps({"t": int(time.time()), "accion": "reiniciar", "papel": "charla"})
        + "\n"
        + json.dumps({"t": 1, "accion": "nada"})
        + "\n",
        encoding="utf-8",
    )
    vigia = subprocess.Popen(
        [str(repo / "services" / "host-rs" / "target" / "release" / "daimon-traje"), "vigilar", "--config", "x"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        time.sleep(0.5)
        salida = _daimon(repo, "status").stdout
    finally:
        vigia.kill()
        vigia.wait(timeout=10)
    assert re.search(r"traje: vigilando · perfil del \d\d/\d\d \d\d:\d\d · 1 acciones hoy", salida), salida


def test_codigo_apagado_no_se_reporta_como_no_arranco(repo: Path) -> None:
    """Con el código apagado por el traje, `up` y `status` lo dicen, sin «no arrancó»."""
    marca = repo / "se-levanto"
    (repo / "scripts" / "start-llm.sh").write_text(f"#!/usr/bin/env bash\ntouch '{marca}'\n", encoding="utf-8")
    cfg = repo / ".daimon-runtime"
    cfg.mkdir(parents=True, exist_ok=True)
    codigo = cfg / "local-model.codigo.env"
    codigo.write_text("DAIMON_LLM_APAGADO=1\n", encoding="utf-8")
    extra = {"DAIMON_LOCAL_NUCLEO": "1", "DAIMON_CODE_MODEL_CONFIG": str(codigo)}

    hecho = _daimon(repo, "up", servicios="llm", **extra)
    estado = _daimon(repo, "status", servicios="llm", **extra)

    salida = hecho.stdout + hecho.stderr
    assert "código: apagado por el traje" in salida, salida
    assert "no arrancó" not in salida
    assert not marca.exists(), "el código apagado no puede levantar el motor"
    assert "código: apagado por el traje" in estado.stdout


def test_helper_rechaza_un_entorno_sin_puertos_de_prueba(repo: Path) -> None:
    """El helper falla antes de correr nada si el entorno podría tocar los servicios reales."""
    from daimon_aislado import entorno_aislado, verificar_aislado

    bueno = entorno_aislado(repo)
    verificar_aislado(bueno, repo)  # con el entorno aislado no levanta
    malos = [
        {**bueno, "DAIMON_LLM_PORT": "8000"},
        {**bueno, "DAIMON_NUCLEO_PORT": "8005"},
        {k: v for k, v in bueno.items() if k != "DAIMON_LLM_PORT"},
        {**bueno, "DAIMON_RUN_DIR": "/home/ana/.daimon-runtime/run"},
    ]
    for mal in malos:
        with pytest.raises(AssertionError):
            verificar_aislado(mal, repo)


def _esperar_archivo(ruta: Path, segundos: float = 8) -> bool:
    limite = time.time() + segundos
    while time.time() < limite:
        if ruta.exists():
            return True
        time.sleep(0.2)
    return ruta.exists()


def test_up_no_calibra_con_motores_andando(repo: Path) -> None:
    """Recalibrar con el llm cargado le come la memoria y la VRAM al modelo que está sirviendo."""
    _traje_falso(repo, calibrado=False)
    motor = _motor_vivo(repo, "llm")
    try:
        hecho = _daimon(repo, "up")
    finally:
        motor.kill()
        motor.wait(timeout=10)

    assert "traje: no calibro, hay motores andando" in hecho.stdout, hecho.stdout + hecho.stderr
    assert not any(linea.startswith("calibrar") for linea in _llamadas(repo)), _llamadas(repo)


def test_down_mata_el_vigia_por_su_pid_file(repo: Path) -> None:
    """El vigía se encuentra por el PID que dejó en $RUN, no sólo por el patrón de la línea de comando."""
    run = repo / "run"
    run.mkdir(exist_ok=True)
    # Un vigía cuya ruta NO matchea el patrón de este repo: sólo lo encuentra el PID file.
    vigia = subprocess.Popen(["bash", "-c", "exec -a '/otro/daimon-traje vigilar --config x' sleep 600"])
    (run / "traje-vigia.pid").write_text(str(vigia.pid), encoding="utf-8")
    try:
        hecho = _daimon(repo, "down")
        assert hecho.returncode == 0, hecho.stdout + hecho.stderr
        assert vigia.wait(timeout=10) is not None
    finally:
        if vigia.poll() is None:
            vigia.kill()
    assert not (run / "traje-vigia.pid").exists()


def test_down_no_mata_un_pid_que_no_es_el_vigia(repo: Path) -> None:
    """Un PID viejo reciclado por otro proceso no se mata: la línea de comando tiene que ser la del vigía."""
    run = repo / "run"
    run.mkdir(exist_ok=True)
    ajeno = subprocess.Popen(["sleep", "600"])
    (run / "traje-vigia.pid").write_text(str(ajeno.pid), encoding="utf-8")
    try:
        _daimon(repo, "down")
        assert ajeno.poll() is None, "down mató un proceso que no era el vigía"
    finally:
        ajeno.kill()


def test_vigia_escribe_su_salida_en_traje_vigia_out(repo: Path) -> None:
    """La salida del vigía va a traje-vigia.out: `traje.log` es el diario de acciones de la carpeta de config."""
    _traje_falso(repo, calibrado=True, vigilar_vive=True)

    _daimon(repo, "up")

    run = repo / "run"
    try:
        assert _esperar_archivo(run / "traje-vigia.out"), "el vigía no dejó su salida en traje-vigia.out"
        assert not (run / "traje.log").exists()
        assert _esperar_archivo(run / "traje-vigia.pid"), "el vigía tiene que dejar su PID en $RUN"
    finally:
        _daimon(repo, "down")  # también prueba que `down` para el vigía que arrancó `up`


def test_restart_one_llm_con_codigo_apagado_por_el_traje_sale_bien(repo: Path) -> None:
    """Con el código apagado por el traje, `restart-one llm` para el motor (si corre) y sale 0. Antes
    salía 1 porque `start_one` da 2, y el vigía leía eso como fallo y revertía el Apagar."""
    cfg = repo / ".daimon-runtime"
    cfg.mkdir(parents=True, exist_ok=True)
    codigo = cfg / "local-model.codigo.env"
    codigo.write_text("DAIMON_LLM_APAGADO=1\n", encoding="utf-8")
    marca = repo / "se-levanto"
    (repo / "scripts" / "start-llm.sh").write_text(f"#!/usr/bin/env bash\ntouch '{marca}'\n", encoding="utf-8")
    viejo = _motor_vivo(repo, "llm")

    hecho = _daimon(repo, "restart-one", "llm", DAIMON_LOCAL_NUCLEO="1", DAIMON_CODE_MODEL_CONFIG=str(codigo))

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "código: apagado por el traje" in hecho.stdout, hecho.stdout + hecho.stderr
    assert viejo.poll() is not None, "el motor que corría tiene que quedar parado"
    assert not _escucha(PUERTO_LLM)
    assert not marca.exists(), "el código apagado no puede levantarse"


def _traje_en_debug(repo: Path) -> Path:
    """Mueve el `daimon-traje` falso de release a debug: sólo ese binario existe."""
    release = _traje_falso(repo, calibrado=False)
    debug = repo / "services" / "host-rs" / "target" / "debug" / "daimon-traje"
    debug.parent.mkdir(parents=True, exist_ok=True)
    release.replace(debug)
    return debug


def test_up_usa_el_traje_de_debug_si_no_hay_release(repo: Path) -> None:
    """`up` busca el traje en release y después en debug, como `daimon-o instalar`."""
    _traje_en_debug(repo)

    hecho = _daimon(repo, "up")

    assert "traje: sin compilar" not in hecho.stdout, hecho.stdout + hecho.stderr
    assert any(linea.startswith("calibrar") for linea in _llamadas(repo)), _llamadas(repo)


def test_up_no_calibra_con_la_maquina_cargada(repo: Path) -> None:
    """Calibrar carga un modelo y mide con toda la máquina: con la carga por encima de la mitad de los
    núcleos el resultado no sirve. El umbral se puede pisar con DAIMON_TRAJE_CARGA_MAX."""
    _traje_falso(repo, calibrado=False)

    hecho = _daimon(repo, "up", DAIMON_TRAJE_CARGA_MAX="-1")

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "traje: no calibro, la máquina está cargada" in hecho.stdout, hecho.stdout + hecho.stderr
    assert not any(linea.startswith("calibrar") for linea in _llamadas(repo)), _llamadas(repo)


def test_up_con_solo_nube_no_calibra_y_lo_dice(repo: Path) -> None:
    # Quien usa sólo la nube no espera 15 min de calibración al arrancar (15/12).
    _traje_falso(repo, calibrado=False)
    config = repo / ".daimon-runtime"
    config.mkdir(exist_ok=True)
    (config / "solo-nube").touch()

    hecho = _daimon(repo, "up", DAIMON_O_CONFIG_DIR=str(config))

    assert hecho.returncode == 0, hecho.stdout + hecho.stderr
    assert "sólo la nube" in hecho.stdout
    assert not any(linea.startswith("calibrar") for linea in _llamadas(repo)), _llamadas(repo)
