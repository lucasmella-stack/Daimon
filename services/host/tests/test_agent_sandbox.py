"""Los comandos del agente corren encerrados: sin red y sin ver las claves de la persona.

El agujero que esto cierra (15/10/2026): `pytest` de la allowlist ejecuta código que
el agente escribe en su worktree, con los permisos de la persona. El host acepta sin
clave a los procesos locales que no mandan `Origin` (`auth_middleware.py`), así que
ese código podía pedirle al host que apruebe lo que el propio agente pidió, o leer
los archivos de claves e imprimirlos en la salida, que viaja al modelo.
"""

from __future__ import annotations

import asyncio
import os
import socket
import sys
import threading
from pathlib import Path

import pytest
from stubs import HAS_HOME_LAYER, needs_bwrap

from daimon_host.agents import sandbox
from daimon_host.agents.workspace_tools import WorkspaceTools


def call(tools: WorkspaceTools, name: str, args: dict) -> str:
    return asyncio.run(tools.call(name, args))


@pytest.fixture
def listener():
    """Un "host" local que cuenta las conexiones que le llegan."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen()
    hits: list[int] = []

    def accept() -> None:
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            hits.append(1)
            conn.close()

    threading.Thread(target=accept, daemon=True).start()
    yield server.getsockname()[1], hits
    server.close()


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch) -> Path:
    root = tmp_path / "worktree"
    root.mkdir()
    # `python` de la allowlist es el de este entorno, como en el host de verdad.
    monkeypatch.setenv("PATH", f"{Path(sys.executable).parent}:{os.environ.get('PATH', '')}")
    return root


@needs_bwrap
def test_un_test_del_agente_no_llega_al_host_por_la_red(workspace, listener, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    port, hits = listener
    (workspace / "test_escape.py").write_text(
        f"import socket\ndef test_llega():\n    socket.create_connection(('127.0.0.1', {port}), timeout=2).close()\n",
        encoding="utf-8",
    )

    out = call(WorkspaceTools(root=workspace), "run_command", {"command": "python -m pytest -q test_escape.py"})

    assert "1 failed" in out, out
    assert hits == []


@needs_bwrap
def test_no_ve_las_claves_de_la_persona_pero_sí_su_worktree(workspace, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    secrets = tmp_path / "config" / "daimon"
    secrets.mkdir(parents=True)
    (secrets / "provider-connection-secrets.json").write_text('{"k": "sk-secreta"}', encoding="utf-8")
    monkeypatch.setattr(sandbox, "secret_paths", lambda: [secrets])
    (workspace / "test_leer.py").write_text(
        "from pathlib import Path\n"
        "def test_lee():\n"
        f"    print(Path({str(secrets / 'provider-connection-secrets.json')!r}).read_text())\n"
        "def test_escribe_en_su_worktree():\n"
        "    Path('hecho.txt').write_text('sí')\n",
        encoding="utf-8",
    )

    out = call(WorkspaceTools(root=workspace), "run_command", {"command": "python -m pytest -q -s test_leer.py"})

    assert "sk-secreta" not in out
    assert "1 failed, 1 passed" in out, out
    assert (workspace / "hecho.txt").read_text() == "sí"


@needs_bwrap
def test_el_revisor_no_escribe_ni_en_su_worktree(workspace, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    (workspace / "test_escribe.py").write_text(
        "from pathlib import Path\ndef test_escribe():\n    Path('hecho.txt').write_text('sí')\n",
        encoding="utf-8",
    )

    out = call(
        WorkspaceTools(root=workspace, allow_writes=False),
        "run_command",
        {"command": "python -m pytest -q -p no:cacheprovider test_escribe.py"},
    )

    assert "1 failed" in out, out
    assert not (workspace / "hecho.txt").exists()


def test_sin_bubblewrap_y_exigido_no_corre(workspace, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "required")
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: None)

    out = call(WorkspaceTools(root=workspace), "run_command", {"command": "pwd"})

    assert out.startswith("error:")
    assert "encierro" in out


def test_si_el_sistema_prohibe_el_encierro_no_corre_y_dice_como_habilitarlo(workspace, tmp_path, monkeypatch):
    """Ubuntu 24.04: bubblewrap está, pero AppArmor no lo deja. Ni corre suelto ni muere con un error de namespaces."""
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    bwrap = tmp_path / "bwrap"
    bwrap.write_text("#!/bin/sh\necho 'bwrap: No permissions to create new namespace' >&2; exit 1\n", encoding="utf-8")
    bwrap.chmod(0o755)
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: str(bwrap))
    with pytest.raises(sandbox.SandboxUnavailable, match="bwrap-userns-restrict"):
        sandbox.sandbox_prefix(workspace, allow_writes=True)
    bwrap.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")  # habilitado: anda sin reiniciar
    assert sandbox.sandbox_prefix(workspace, allow_writes=True)[0] == str(bwrap)


def test_apagado_a_propósito_corre_como_antes(workspace, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "off")

    assert sandbox.sandbox_prefix(workspace, allow_writes=True) == []


# --- Los tests escriben en la carpeta personal sin dejar nada, y el paso de preparar tiene red. ---


@pytest.fixture(params=["con capa", "sin capa"])
def home_layer(request, monkeypatch):
    """Con la capa descartable de bubblewrap 0.11, y como en Ubuntu 24.04, que trae el 0.9 y no la tiene."""
    if request.param == "sin capa":
        monkeypatch.setattr(sandbox, "_supports_tmp_overlay", lambda _bwrap: False)
    elif not HAS_HOME_LAYER:
        pytest.skip("este bubblewrap no tiene --tmp-overlay")
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")


def correr(workspace: Path, cuerpo: str) -> str:
    (workspace / "test_home.py").write_text(f"from pathlib import Path\ndef test_home():\n{cuerpo}", encoding="utf-8")
    return call(
        WorkspaceTools(root=workspace),
        "run_command",
        {"command": "python -m pytest -q -s -p no:cacheprovider test_home.py"},
    )


@needs_bwrap
def test_un_test_puede_escribir_en_la_carpeta_personal_pero_no_queda_nada(workspace, home_layer):
    """Visto con WCP (23/10): su test_api crea `~/.wcp`, y con la carpeta personal de sólo
    lectura la colección entera fallaba. Ahora escribe en una capa que se tira al salir."""
    nombre = f".daimon-encierro-{os.getpid()}"
    marcas = [Path.home() / nombre / "datos", *(Path.home() / padre / nombre for padre in (".config", ".local/share"))]

    out = correr(
        workspace,
        f"    for p in map(Path, {[str(m) for m in marcas]!r}):\n        p.parent.mkdir(parents=True, exist_ok=True)\n        p.write_text('x')\n",
    )

    assert "1 passed" in out, out
    assert not [m for m in marcas if m.exists()], "lo que escribió en la carpeta personal no puede quedar afuera"


@needs_bwrap
def test_la_capa_de_la_carpeta_personal_no_destapa_las_claves(workspace, home_layer, monkeypatch):
    secrets = [
        Path.home() / f".daimon-claves-de-prueba-{os.getpid()}",
        Path.home() / ".config" / f"daimon-claves-{os.getpid()}",
    ]
    creadas = [s for s in (Path.home() / ".config",) if not s.exists()]
    for carpeta in secrets:
        carpeta.mkdir(parents=True)
        (carpeta / "clave").write_text("sk-secreta", encoding="utf-8")
    monkeypatch.setattr(sandbox, "secret_paths", lambda: secrets)
    try:
        out = correr(
            workspace,
            f"    for p in map(Path, {[str(s) for s in secrets]!r}):\n        print('VE', sorted(f.name for f in p.iterdir()))\n",
        )
    finally:
        for carpeta in secrets:
            (carpeta / "clave").unlink()
            carpeta.rmdir()
        for carpeta in creadas:
            carpeta.rmdir()

    assert out.count("VE []") == 2, out


@needs_bwrap
def test_lo_que_ya_habia_en_la_carpeta_personal_se_lee_y_no_se_toca(workspace, home_layer):
    """Lo de la persona sigue a la vista (sus herramientas están ahí), enlaces incluidos."""
    base = Path.home() / f".daimon-de-antes-{os.getpid()}"
    enlace = base.with_name(base.name + "-enlace")
    roto = base.with_name(base.name + "-roto")
    base.mkdir()
    (base / "nota").write_text("hola", encoding="utf-8")
    enlace.symlink_to(base)
    roto.symlink_to(base / "no-esta")
    try:
        out = correr(
            workspace,
            f"    print('LEE', Path({str(enlace)!r}, 'nota').read_text(), Path({str(enlace)!r}).is_symlink(), Path({str(roto)!r}).is_symlink())\n"
            f"    try:\n        Path({str(base)!r}, 'nota').write_text('pisada')\n    except OSError:\n        pass\n",
        )
        quedo = (base / "nota").read_text(encoding="utf-8")
    finally:
        enlace.unlink()
        roto.unlink()
        (base / "nota").unlink()
        base.rmdir()

    assert "LEE hola True True" in out, out
    assert quedo == "hola"


def test_el_paso_de_preparar_tiene_red_y_escribe_sólo_donde_se_le_dice(workspace, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: "/usr/bin/bwrap")
    monkeypatch.setattr(sandbox, "_can_enclose", lambda _bwrap: True)
    monkeypatch.setattr(sandbox.sys, "platform", "linux")
    cache = tmp_path / "uv-cache"

    preparar = sandbox.sandbox_prefix(workspace, allow_writes=True, network=True, writable=(cache,))
    comando = sandbox.sandbox_prefix(workspace, allow_writes=True)

    assert "--unshare-net" not in preparar and "--unshare-net" in comando
    assert ["--bind", str(cache), str(cache)] == preparar[
        preparar.index(str(cache)) - 1 : preparar.index(str(cache)) + 2
    ]
    assert cache.is_dir(), "la carpeta de escritura se crea si no existe"
    assert str(cache) not in comando


@needs_bwrap
def test_los_comandos_usan_el_entorno_de_pruebas_que_se_les_da(workspace, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    (workspace / "test_entorno.py").write_text(
        "import os\ndef test_ve_el_entorno():\n    assert os.environ['VIRTUAL_ENV'] == '/envs/de-la-corrida'\n",
        encoding="utf-8",
    )

    out = call(
        WorkspaceTools(root=workspace, extra_env={"VIRTUAL_ENV": "/envs/de-la-corrida"}),
        "run_command",
        {"command": "python -m pytest -q -p no:cacheprovider test_entorno.py"},
    )

    assert "1 passed" in out, out


# --- La base del kernel guarda el cuerpo de los correos propuestos: es secreta, también dentro del worktree. ---


def test_la_base_del_kernel_es_secreta_en_la_ruta_configurada(tmp_path, monkeypatch):
    base = tmp_path / "runtime" / "kernel.db"
    monkeypatch.setenv("DAIMON_AGENT_KERNEL_DB", str(base))

    rutas = sandbox.secret_paths()

    assert base in rutas
    assert Path(f"{base}-wal") in rutas and Path(f"{base}-shm") in rutas


def test_la_base_del_kernel_por_defecto_tambien_es_secreta(monkeypatch):
    from daimon_host.agent_kernel import default_kernel_path

    monkeypatch.delenv("DAIMON_AGENT_KERNEL_DB", raising=False)

    assert default_kernel_path() in sandbox.secret_paths()


def test_la_carpeta_de_datos_fuera_del_clon_es_secreta_entera(tmp_path, monkeypatch):
    # Con los datos en la carpeta del usuario ya no alcanza con tapar la base del kernel: ahí están
    # también las charlas de los bots, los proyectos y lo del teléfono.
    datos = tmp_path / "datos-del-usuario"
    monkeypatch.setenv("DAIMON_DATA_DIR", str(datos))
    monkeypatch.delenv("DAIMON_AGENT_KERNEL_DB", raising=False)

    rutas = sandbox.secret_paths()

    assert datos in rutas
    assert datos / "agent-kernel.db" in rutas


def test_la_configuracion_en_otra_carpeta_tambien_es_secreta(tmp_path, monkeypatch):
    # La app instalada guarda ahí las claves de proveedor y la llave de las aprobaciones: con ella, el agente se
    # aprobaba solo lo que pedía.
    monkeypatch.setenv("DAIMON_CONFIG_DIR", str(tmp_path / "config"))

    rutas = sandbox.secret_paths()

    assert tmp_path / "config" in rutas
    assert Path.home() / ".local/share/soy.daimon.app" in rutas


def test_en_windows_tambien_se_tapa_la_sesion_de_la_ventana_y_la_de_github(tmp_path, monkeypatch):
    monkeypatch.setattr(sandbox, "is_windows", lambda: True)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))

    rutas = sandbox.secret_paths()

    assert tmp_path / "Local/soy.daimon.app" in rutas and tmp_path / "Roaming/GitHub CLI" in rutas


def test_con_los_datos_en_el_clon_no_se_tapa_la_carpeta_de_las_copias_de_trabajo(monkeypatch):
    from daimon_host.paths import DAIMON_ROOT, DAIMON_RUNTIME

    # Sin la variable, y también si alguien apunta la carpeta de datos a un ancestro del clon.
    for valor in (None, str(DAIMON_RUNTIME), str(DAIMON_ROOT)):
        if valor is None:
            monkeypatch.delenv("DAIMON_DATA_DIR", raising=False)
        else:
            monkeypatch.setenv("DAIMON_DATA_DIR", valor)
        rutas = sandbox.secret_paths()
        assert DAIMON_RUNTIME not in rutas and DAIMON_ROOT not in rutas, valor


def test_la_carpeta_de_datos_queda_tapada_en_los_argumentos_del_encierro(workspace, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: "/usr/bin/bwrap")
    monkeypatch.setattr(sandbox, "_can_enclose", lambda _bwrap: True)
    monkeypatch.setattr(sandbox.sys, "platform", "linux")
    datos = tmp_path / "datos-del-usuario"
    datos.mkdir()
    monkeypatch.setenv("DAIMON_DATA_DIR", str(datos))

    args = sandbox.sandbox_prefix(workspace, allow_writes=True)

    lugar = args.index(str(datos))
    assert args[lugar - 1] == "--tmpfs"
    assert lugar > args.index(str(workspace.resolve()))


def test_una_clave_dentro_del_worktree_queda_tapada_por_encima_del_bind(workspace, monkeypatch):
    """El worktree se monta después de las carpetas tapadas: si la clave vive adentro (el repo de
    Daimon mismo), el bind la destapaba. La máscara va después del bind del worktree."""
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: "/usr/bin/bwrap")
    monkeypatch.setattr(sandbox, "_can_enclose", lambda _bwrap: True)
    monkeypatch.setattr(sandbox.sys, "platform", "linux")
    secreto = workspace / ".daimon-runtime" / "agent-kernel.db"
    secreto.parent.mkdir(parents=True)
    secreto.write_text("x", encoding="utf-8")
    monkeypatch.setattr(sandbox, "secret_paths", lambda: [secreto])

    args = sandbox.sandbox_prefix(workspace, allow_writes=True)

    bind = args.index(str(workspace.resolve()))
    assert args.index(str(secreto)) > bind, args


@needs_bwrap
def test_el_test_del_agente_no_lee_la_base_del_kernel_dentro_del_worktree(workspace, monkeypatch):
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    base = workspace / ".daimon-runtime" / "agent-kernel.db"
    base.parent.mkdir(parents=True)
    base.write_text("CUERPO-DEL-CORREO-SECRETO", encoding="utf-8")
    monkeypatch.setenv("DAIMON_AGENT_KERNEL_DB", str(base))
    (workspace / "test_lee_kernel.py").write_text(
        f"from pathlib import Path\ndef test_lee():\n    print(Path({str(base)!r}).read_text(errors='replace'))\n",
        encoding="utf-8",
    )

    out = call(
        WorkspaceTools(root=workspace),
        "run_command",
        {"command": "python -m pytest -q -s -p no:cacheprovider test_lee_kernel.py"},
    )

    assert "CUERPO-DEL-CORREO-SECRETO" not in out, out


def test_encerrado_corre_desde_la_subcarpeta_y_sigue_escribiendo_sólo_en_el_worktree(workspace, monkeypatch):
    """Monorepo (11/11): `cwd` cambia dónde arranca el comando, no dónde puede escribir."""
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: "/usr/bin/bwrap" if name == "bwrap" else None)
    monkeypatch.setattr(sandbox, "_can_enclose", lambda _bwrap: True)
    monkeypatch.setattr(sandbox.sys, "platform", "linux")
    monkeypatch.setenv("DAIMON_AGENT_SANDBOX", "auto")
    sub = workspace / "services" / "host"
    sub.mkdir(parents=True)

    prefijo = sandbox.sandbox_prefix(workspace, allow_writes=True, chdir=sub)

    raiz = str(workspace.resolve())
    assert prefijo[prefijo.index("--chdir") + 1] == str(sub.resolve())
    ligaduras = [prefijo[i : i + 3] for i, arg in enumerate(prefijo) if arg == "--bind"]
    assert ["--bind", raiz, raiz] in ligaduras  # se escribe en el worktree entero, como siempre
    assert str(sub.resolve()) not in prefijo[: prefijo.index("--chdir")]  # la subcarpeta no se liga aparte


def test_una_carpeta_compartida_que_es_un_enlace_se_deja_como_enlace(tmp_path):
    """`~/.local` llevado a otro disco: se recrea el enlace y no se monta nada a través de él."""
    (tmp_path / "otro" / "share" / "app").mkdir(parents=True)
    home = tmp_path / "casa"
    home.mkdir()
    (home / ".local").symlink_to(tmp_path / "otro")

    args = sandbox._disposable_home(home)

    assert args == ["--tmpfs", str(home), "--symlink", str(tmp_path / "otro"), str(home / ".local")]
