"""scripts/daimon-o: prender, mirar y apagar Daimon-O suelto, con motores de mentira.

Lo que le pasó a la primera persona que lo instaló desde Hugging Face (7/12/2026): el instalador le
decía «scripts/daimon-o arrancar», el archivo llegaba sin permiso de ejecución y probó con sudo; al
volver a prender leyó «ya hay algo en :8005 — no lo toco»; y en la pantalla vio tres modelos y creyó
que el de código no se había bajado.
"""

from __future__ import annotations

import contextlib
import json
import os
import pty
import shutil
import signal
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

# Un llama-server de mentira: contesta /health y nada más. Se llama así porque `parar` sólo apaga lo
# que reconoce como motor por su línea de comando.
FAKE_MOTOR = """#!/usr/bin/env python3
import os, signal, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer

# Cómo se apaga: como un llama-server real que tarda en soltar el modelo («lento»), uno colgado que no
# hace caso a la señal («terco»), o al toque (sin la variable).
modo = os.environ.get("FAKE_MOTOR_TERM")
if modo == "lento":
    def chau(*_):
        time.sleep(2)
        os._exit(0)
    signal.signal(signal.SIGTERM, chau)
elif modo == "terco":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        data = b'{"status":"ok"}'
        self.send_response(200); self.send_header("Content-Length", str(len(data))); self.end_headers()
        self.wfile.write(data)

HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
"""


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _listening(port: int) -> bool:
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


@pytest.fixture
def repo(tmp_path):
    """El repo en chico: el script de verdad, la puerta de verdad y dos motores de mentira."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(ROOT / "scripts/daimon-o", tmp_path / "scripts")
    (tmp_path / "services/host").mkdir(parents=True)
    (tmp_path / "services/host/daimon_host").symlink_to(ROOT / "services/host/daimon_host")
    fake = tmp_path / "llama-server"
    fake.write_text(FAKE_MOTOR)
    (tmp_path / "scripts/start-nucleo.sh").write_text(f'exec python3 "{fake}" "$DAIMON_NUCLEO_PORT"\n')
    (tmp_path / "scripts/start-llm.sh").write_text(f'exec python3 "{fake}" "$DAIMON_LLM_PORT"\n')
    config = tmp_path / "config"
    config.mkdir()
    (config / "nucleo.env").touch()
    (config / "local-model.codigo.env").touch()
    ports = {"nucleo": _free_port(), "codigo": _free_port(), "puerta": _free_port()}
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_") and k != "SUDO_USER"}
    env.update(
        DAIMON_O_CONFIG_DIR=str(config),
        DAIMON_MODELS_ROOT=str(tmp_path / "modelos"),
        DAIMON_NUCLEO_PORT=str(ports["nucleo"]),
        DAIMON_LLM_PORT=str(ports["codigo"]),
        DAIMON_O_PORT=str(ports["puerta"]),
    )

    def run(*args: str, **extra: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["bash", str(tmp_path / "scripts/daimon-o"), *args],
            env={**env, **extra},
            cwd=tmp_path,
            capture_output=True,
            text=True,
            timeout=120,
        )

    yield run, ports
    run("parar")
    _matar_lo_que_quede(fake)


def _matar_lo_que_quede(fake: Path) -> None:
    """Red de seguridad: si un test falló a mitad, que no queden motores de mentira vivos."""
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            cmdline = (proc / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
        except OSError:
            continue
        if str(fake) in cmdline:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(int(proc.name), signal.SIGKILL)


def test_arrancar_prende_los_dos_motores_y_la_puerta_y_dice_donde_entrar(repo):
    run, ports = repo

    out = run("arrancar")

    assert out.returncode == 0, out.stdout + out.stderr
    assert all(_listening(port) for port in ports.values())
    # Lo último que lee quien instala: una sola dirección y un solo modelo.
    final = out.stdout.strip().splitlines()[-3:]
    assert f"http://127.0.0.1:{ports['puerta']}" in "\n".join(final)
    assert "daimon-o" in "\n".join(final)
    with urllib.request.urlopen(f"http://127.0.0.1:{ports['puerta']}/v1/models", timeout=10) as response:
        assert [model["id"] for model in json.load(response)["data"]] == ["daimon-o"]


def test_arrancar_de_nuevo_dice_que_ya_estaba_prendido(repo):
    """Antes decía «ya hay algo en :8005 — no lo toco», que se leía como un problema."""
    run, ports = repo
    run("arrancar")

    out = run("arrancar")

    assert out.returncode == 0, out.stdout + out.stderr
    assert out.stdout.count("ya estaba prendid") == 3
    assert "no lo toco" not in out.stdout


# Algo que ocupa un puerto y no es un motor: acepta la conexión y la corta.
NO_ES_MOTOR = """import socket, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
s.listen()
while True:
    c, _ = s.accept()
    c.close()
"""


def _esperar_puerto(port: int) -> None:
    for _ in range(50):
        if _listening(port):
            return
        subprocess.run(["sleep", "0.1"], check=False)
    raise AssertionError(f"nadie escucha en :{port}")


def test_un_motor_que_ya_responde_y_no_arranco_este_script_se_usa_y_no_se_apaga(repo, tmp_path):
    """Pasa con el Daimon completo prendido, o si se perdió el registro de la corrida anterior: antes
    decía «lo está usando otro programa» y proponía cambiar el puerto, que se leía como un error."""
    run, ports = repo
    ajeno = subprocess.Popen(["python3", str(tmp_path / "llama-server"), str(ports["codigo"])])
    try:
        _esperar_puerto(ports["codigo"])

        out = run("arrancar")

        assert out.returncode == 0, out.stdout + out.stderr
        assert f"codigo: ya hay un motor respondiendo en :{ports['codigo']}" in out.stdout
        assert "otro programa" not in out.stdout and "DAIMON_LLM_PORT" not in out.stdout
        assert f"http://127.0.0.1:{ports['puerta']}" in out.stdout
        run("parar")
        assert ajeno.poll() is None, "lo que no arrancó este script no se apaga"
    finally:
        ajeno.terminate()
        ajeno.wait(timeout=10)


def test_un_puerto_ocupado_por_algo_que_no_es_un_motor_frena_antes_de_prender_nada(repo, tmp_path):
    run, ports = repo
    (tmp_path / "ocupa.py").write_text(NO_ES_MOTOR)
    ajeno = subprocess.Popen(["python3", str(tmp_path / "ocupa.py"), str(ports["codigo"])])
    try:
        _esperar_puerto(ports["codigo"])

        empezo = time.monotonic()
        out = run("arrancar")

        assert out.returncode != 0
        assert time.monotonic() - empezo < 30, "no se queda esperando a un motor que no va a contestar"
        assert f":{ports['codigo']}" in out.stdout and "otro programa" in out.stdout
        assert "DAIMON_LLM_PORT=<puerto> bash scripts/daimon-o arrancar" in out.stdout
        assert not _listening(ports["nucleo"]) and not _listening(ports["puerta"])
        assert ajeno.poll() is None
    finally:
        ajeno.terminate()
        ajeno.wait(timeout=10)


def test_estado_y_parar_cuentan_a_los_tres(repo):
    run, ports = repo
    run("arrancar")

    estado = run("estado").stdout
    apagar = run("parar").stdout

    assert estado.count("responde") == 3 and "puerta" in estado
    assert apagar.count("apagad") == 3
    assert not any(_listening(port) for port in ports.values())
    assert run("estado").stdout.count("apagad") == 3


def test_parar_espera_a_que_los_motores_suelten_el_puerto(repo):
    """«apagado» se decía al mandar la señal: un motor que tardaba en cerrarse seguía ocupando el puerto,
    y un `arrancar` enseguida leía «ya hay algo en :8005» (y este test fallaba una vez de cada dos)."""
    run, ports = repo
    assert run("arrancar", FAKE_MOTOR_TERM="lento").returncode == 0

    apagar = run("parar").stdout

    assert apagar.count("apagado") == 3, apagar
    assert not any(_listening(port) for port in ports.values())


def test_un_motor_que_no_se_cierra_se_apaga_a_la_fuerza_y_se_dice(repo):
    run, ports = repo
    assert run("arrancar", FAKE_MOTOR_TERM="terco").returncode == 0

    empezo = time.monotonic()
    apagar = run("parar", DAIMON_O_STOP_WAIT="2")

    assert time.monotonic() - empezo < 20, "no se queda esperando para siempre"
    assert not any(_listening(port) for port in ports.values())
    assert "nucleo: apagado a la fuerza" in apagar.stdout and "codigo: apagado a la fuerza" in apagar.stdout
    assert "puerta: apagado\n" in apagar.stdout + "\n"


def test_con_sudo_no_corre_y_explica_por_que(repo):
    """Con sudo los 14,6 GB de modelos quedaban en la carpeta de root y a su nombre."""
    run, ports = repo

    out = run("arrancar", SUDO_USER="alguien")

    assert out.returncode != 0
    assert "sudo" in out.stdout and "bash scripts/daimon-o arrancar" in out.stdout
    assert not any(_listening(port) for port in ports.values())


def test_los_mensajes_dicen_el_comando_con_bash():
    """El archivo puede llegar sin permiso de ejecución (Hugging Face no lo guarda al subir por su API):
    «scripts/daimon-o arrancar» a secas daba «Permiso denegado»."""
    texto = (ROOT / "scripts/daimon-o").read_text(encoding="utf-8")
    sin_bash = [
        line.strip()
        for line in texto.splitlines()
        if "scripts/daimon-o " in line and "bash scripts/daimon-o " not in line and not line.lstrip().startswith("#")
    ]

    assert sin_bash == []
    ayuda = subprocess.run(["bash", str(ROOT / "scripts/daimon-o")], capture_output=True, text=True)
    assert ayuda.returncode == 2 and "bash scripts/daimon-o instalar" in ayuda.stdout


# ---- instalar: con placa, sin placa y eligiendo en la terminal ------------------------------------

# `daimon_host.daimon_o` de mentira: anota con qué lo llamaron. `evaluar` sale con FAKE_EVALUAR
# (0 entra, 1 no entra, 3 la placa no alcanza pero el procesador sí), salvo con --sin-placa.
FAKE_ARMAR = """import os, sys
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write("armar " + " ".join(sys.argv[1:]) + "\\n")
if sys.argv[1] == "evaluar" and "--sin-placa" not in sys.argv:
    sys.exit(int(os.environ.get("FAKE_EVALUAR", "0")))
"""

FAKE_INSTALL_LLAMA = """echo "motor $DAIMON_LLAMA_VARIANT sha=$DAIMON_LLAMA_SHA256 $1" >> "$FAKE_LOG"
mkdir -p "$INSTALL_BIN_DIR" && : > "$INSTALL_BIN_DIR/llama-server" && chmod +x "$INSTALL_BIN_DIR/llama-server"
[ "$DAIMON_LLAMA_VARIANT" = cuda ] && : > "$INSTALL_LIB_DIR/libggml-cuda.so"
exit 0
"""

FAKE_NVIDIA_SMI = """#!/bin/sh
echo "580.95.05"
"""

# Lo que el script necesita del sistema, y nada más: así `nvidia-smi` existe sólo si la prueba lo pone.
TOOLS = (
    "bash",
    "sh",
    "python3",
    "curl",
    "tar",
    "uname",
    "dirname",
    "sed",
    "cat",
    "head",
    "mkdir",
    "chmod",
    "env",
    "tr",
    "awk",
    "cut",
    "nproc",
)


@pytest.fixture
def instalador(tmp_path):
    """El script de verdad con todo lo que baja o mide cambiado por dobles que anotan."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(ROOT / "scripts/daimon-o", tmp_path / "scripts")
    (tmp_path / "scripts/install-llama.sh").write_text(FAKE_INSTALL_LLAMA)
    paquete = tmp_path / "services/host/daimon_host"
    paquete.mkdir(parents=True)
    (paquete / "__init__.py").touch()
    (paquete / "daimon_o.py").write_text(FAKE_ARMAR)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for tool in TOOLS:
        (bin_dir / tool).symlink_to(shutil.which(tool))
    log = tmp_path / "llamadas.log"
    log.touch()
    env = {
        "PATH": str(bin_dir),
        "HOME": str(tmp_path / "home"),
        "FAKE_LOG": str(log),
        "DAIMON_O_CONFIG_DIR": str(tmp_path / "config"),
        "DAIMON_MODELS_ROOT": str(tmp_path / "modelos"),
    }

    def run(*args: str, teclas: str | None = None, **extra: str) -> tuple[int, str]:
        """Corre `daimon-o`. Con `teclas`, la entrada es una terminal de verdad y se le escribe eso."""
        orden = [shutil.which("bash"), str(tmp_path / "scripts/daimon-o"), *args]
        if teclas is None:
            out = subprocess.run(
                orden,
                env={**env, **extra},
                cwd=tmp_path,
                capture_output=True,
                text=True,
                stdin=subprocess.DEVNULL,
                timeout=60,
                check=False,
            )
            return out.returncode, out.stdout + out.stderr
        amo, esclavo = pty.openpty()
        try:
            proceso = subprocess.Popen(
                orden,
                env={**env, **extra},
                cwd=tmp_path,
                stdin=esclavo,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            os.write(amo, teclas.encode())
            salida, _ = proceso.communicate(timeout=60)
            return proceso.returncode, salida
        finally:
            os.close(amo)
            os.close(esclavo)

    def con_placa() -> None:
        smi = bin_dir / "nvidia-smi"
        smi.write_text(FAKE_NVIDIA_SMI)
        smi.chmod(0o755)

    return run, lambda: log.read_text().splitlines(), con_placa


def test_instalar_con_placa_sigue_como_siempre_y_no_pregunta(instalador):
    run, llamadas, con_placa = instalador
    con_placa()

    code, out = run("instalar")

    assert code == 0, out
    assert llamadas()[0] == "armar evaluar"
    assert any(line.startswith("motor cuda sha=f150cc31") for line in llamadas())
    assert llamadas()[-1].startswith("armar configurar") and "--sin-placa" not in llamadas()[-1]
    assert "procesador" not in out


def test_instalar_sin_placa_pedido_a_mano_baja_el_motor_de_procesador_con_su_huella(instalador):
    run, llamadas, _ = instalador

    code, out = run("instalar", "--sin-placa")

    assert code == 0, out
    assert llamadas()[0] == "armar evaluar --sin-placa"
    assert "armar bajar" in llamadas()
    assert any(line.startswith("motor cpu sha=ab56524c") and line.endswith(" b12721") for line in llamadas())
    assert llamadas()[-1].startswith("armar configurar") and llamadas()[-1].endswith("--sin-placa")
    # Lo último que lee: que quedó por el procesador y cómo prenderlo.
    assert "sólo con el procesador" in out and out.strip().endswith("bash scripts/daimon-o arrancar")


def test_sin_placa_y_sin_terminal_no_instala_nada_y_dice_como_seguir(instalador):
    """Corrido desde otro programa no hay a quién preguntarle: no se bajan 14,6 GB por las dudas."""
    run, llamadas, _ = instalador

    code, out = run("instalar")

    assert code == 1
    assert "no encontré una placa NVIDIA" in out
    assert "bash scripts/daimon-o instalar --sin-placa" in out
    assert llamadas() == []


@pytest.mark.parametrize("teclas", ["\n", "s\n", "S\n", "si\n", "sí\n"])
def test_sin_placa_en_la_terminal_pregunta_y_con_enter_o_si_sigue_por_el_procesador(instalador, teclas):
    run, llamadas, _ = instalador

    code, out = run("instalar", teclas=teclas)

    assert code == 0, out
    assert "no encontré una placa NVIDIA" in out and "[S/n]" in out
    assert llamadas()[0] == "armar evaluar --sin-placa"
    assert any(line.startswith("motor cpu ") for line in llamadas())


@pytest.mark.parametrize("teclas", ["n\n", "no\n", "N\n", "cualquier cosa\n"])
def test_sin_placa_en_la_terminal_con_no_no_instala_nada(instalador, teclas):
    run, llamadas, _ = instalador

    code, out = run("instalar", teclas=teclas)

    assert code == 1
    assert llamadas() == []
    assert "No se instaló nada" in out


def test_una_placa_que_no_alcanza_tambien_ofrece_el_procesador(instalador):
    """Placa de 2 GB: `evaluar` dice que no entra pero que el procesador sí (sale con 3)."""
    run, llamadas, con_placa = instalador
    con_placa()

    code, out = run("instalar", teclas="\n", FAKE_EVALUAR="3")

    assert code == 0, out
    assert llamadas()[:2] == ["armar evaluar", "armar evaluar --sin-placa"]
    assert any(line.startswith("motor cpu ") for line in llamadas())

    code, out = run("instalar", FAKE_EVALUAR="3")
    assert code == 1 and "bash scripts/daimon-o instalar --sin-placa" in out


def test_si_no_entra_ni_por_el_procesador_no_ofrece_nada(instalador):
    run, llamadas, con_placa = instalador
    con_placa()

    code, out = run("instalar", teclas="\n", FAKE_EVALUAR="1")

    assert code == 1
    assert llamadas() == ["armar evaluar"]
    assert "[S/n]" not in out


def test_un_controlador_viejo_dice_que_hay_que_actualizarlo_y_ofrece_el_procesador(instalador, tmp_path):
    run, llamadas, _ = instalador
    smi = tmp_path / "bin/nvidia-smi"
    smi.write_text('#!/bin/sh\necho "535.183.01"\n')
    smi.chmod(0o755)

    code, out = run("instalar")

    assert code == 1
    assert "535.183.01" in out and "570" in out
    assert "bash scripts/daimon-o instalar --sin-placa" in out
    assert llamadas() == []


FAKE_TRAJE = """#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
"""


def _traje_falso(tmp_path):
    """Un daimon-traje de mentira en release: anota cada llamada en FAKE_LOG."""
    binario = tmp_path / "services/host-rs/target/release/daimon-traje"
    binario.parent.mkdir(parents=True, exist_ok=True)
    binario.write_text(FAKE_TRAJE)
    binario.chmod(0o755)


def _puerto_libre() -> str:
    """Un puerto que nadie escucha. Los motores reales viven en :8000 y :8005: los tests no los miran."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return str(s.getsockname()[1])


def test_instalar_calibra_si_la_maquina_esta_libre(instalador, tmp_path):
    run, llamadas, _ = instalador
    _traje_falso(tmp_path)

    code, out = run(
        "instalar",
        "--sin-placa",
        DAIMON_LLM_PORT=_puerto_libre(),
        DAIMON_NUCLEO_PORT=_puerto_libre(),
        DAIMON_TRAJE_CARGA_MAX="1000",
    )

    assert code == 0, out
    assert any(line.startswith("calibrar") for line in llamadas()), llamadas()


def test_instalar_no_calibra_con_la_maquina_cargada_y_sigue(instalador, tmp_path):
    """Como `up`: calibrar con la carga por encima de la mitad de los núcleos no sirve. La instalación
    sigue igual, con la configuración de siempre."""
    run, llamadas, _ = instalador
    _traje_falso(tmp_path)

    code, out = run(
        "instalar",
        "--sin-placa",
        DAIMON_LLM_PORT=_puerto_libre(),
        DAIMON_NUCLEO_PORT=_puerto_libre(),
        DAIMON_TRAJE_CARGA_MAX="-1",
    )

    assert code == 0, out
    assert "traje: no calibro, la máquina está cargada" in out, out
    assert not any(line.startswith("calibrar") for line in llamadas()), llamadas()
    assert llamadas()[-1].startswith("armar configurar"), llamadas()


def test_instalar_no_calibra_con_motores_andando(instalador, tmp_path):
    run, llamadas, _ = instalador
    _traje_falso(tmp_path)
    ocupado = socket.socket()
    ocupado.bind(("127.0.0.1", 0))
    ocupado.listen(1)
    try:
        code, out = run(
            "instalar",
            "--sin-placa",
            DAIMON_LLM_PORT=_puerto_libre(),
            DAIMON_NUCLEO_PORT=str(ocupado.getsockname()[1]),
            DAIMON_TRAJE_CARGA_MAX="1000",
        )
    finally:
        ocupado.close()

    assert code == 0, out
    assert "traje: no calibro, hay motores andando" in out, out
    assert not any(line.startswith("calibrar") for line in llamadas()), llamadas()


def test_instalar_no_calibra_con_el_vigia_del_traje_vivo(instalador, tmp_path):
    run, llamadas, _ = instalador
    _traje_falso(tmp_path)
    vigia = subprocess.Popen(
        ["bash", "-c", f"exec -a '/otro/daimon-traje vigilar --config {tmp_path / 'config'}' sleep 600"]
    )
    try:
        code, out = run(
            "instalar",
            "--sin-placa",
            DAIMON_LLM_PORT=_puerto_libre(),
            DAIMON_NUCLEO_PORT=_puerto_libre(),
            DAIMON_TRAJE_CARGA_MAX="1000",
        )
    finally:
        vigia.kill()
        vigia.wait(timeout=10)

    assert code == 0, out
    assert "el vigía del traje está vigilando" in out, out
    assert not any(line.startswith("calibrar") for line in llamadas()), llamadas()


@pytest.mark.parametrize("placa", [False, True])
def test_motor_baja_solo_el_que_le_toca_al_equipo_sin_preguntar(instalador, placa):
    """Lo pide la app al poner en uso el primer modelo: sin terminal y sin bajar ningún modelo."""
    run, llamadas, con_placa = instalador
    if placa:
        con_placa()

    code, out = run("motor")

    assert code == 0, out
    assert [line.split()[:2] for line in llamadas()] == [["motor", "cuda" if placa else "cpu"]]
