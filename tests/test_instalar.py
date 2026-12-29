"""scripts/instalar.sh: el instalador de un comando, sin bajar ni compilar nada de verdad.

Las herramientas (git, pnpm, cargo, uv…) son guiones falsos en un PATH armado acá que anotan cómo
los llamaron; el clon es una carpeta de mentira con los guiones que el instalador invoca.
"""

from __future__ import annotations

import sys
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "instalar.sh"
#: Lo del sistema que el instalador usa de verdad; el resto del PATH no entra.
REAL_TOOLS = (
    "bash",
    "uname",
    "python3",
    "dirname",
    "grep",
    "ls",
    "cat",
    "mkdir",
    "env",
    "sed",
    "tr",
    "head",
)
STUBS = ("git", "curl", "pnpm", "cargo", "uv")


def _stub(path: Path, body: str) -> None:
    path.write_text("#!/usr/bin/env bash\n" + body, encoding="utf-8")
    path.chmod(0o755)


def _env(tmp_path: Path, *, without: tuple[str, ...] = ()) -> dict[str, str]:
    """Un PATH con sólo lo necesario: cada herramienta falsa anota su llamada en `llamadas.log`."""
    fake = tmp_path / "bin"
    fake.mkdir()
    for tool in REAL_TOOLS:
        (fake / tool).symlink_to(shutil.which(tool))
    log = tmp_path / "llamadas.log"
    for tool in STUBS:
        if tool not in without:
            _stub(fake / tool, f'echo "{tool} $*" >> "{log}"\n')
    if "node" not in without:
        _stub(
            fake / "node", 'if [ "$1" = "-p" ]; then echo 22; else echo v22.0.0; fi\n'
        )
    return {
        "PATH": str(fake),
        "HOME": str(tmp_path / "home"),
        "DAIMON_INSTALAR_ESCRITORIO": "0",
        "DAIMON_HOME": str(tmp_path / "daimon"),
    }


def _calls(tmp_path: Path) -> list[str]:
    log = tmp_path / "llamadas.log"
    return log.read_text(encoding="utf-8").splitlines() if log.exists() else []


def _fake_clone(tmp_path: Path, *, modelo: int = 0, up: int = 0) -> Path:
    """Un clon de mentira con el instalador de verdad y los guiones que llama, que anotan y salen."""
    repo = tmp_path / "clon"
    (repo / "scripts" / "desktop").mkdir(parents=True)
    (repo / "services" / "host").mkdir(parents=True)
    (repo / "services" / "host-rs").mkdir()
    shutil.copy(SCRIPT, repo / "scripts" / "instalar.sh")
    log = tmp_path / "llamadas.log"
    # `up` sale mal por un servicio opcional (como el de verdad); `status` responde por los que le
    # piden en DAIMON_SERVICES: distinto de cero quiere decir que un esencial no levantó.
    _stub(
        repo / "scripts" / "daimon",
        f'echo "daimon $* [${{DAIMON_SERVICES:-todos}}]" >> "{log}"\n'
        'if [ "$1" = up ]; then echo "Estado: prueba"; echo "  ✗ RAG caído"; exit 1; fi\n'
        f"exit {up}\n",
    )
    _stub(
        repo / "scripts" / "daimon-o", f'echo "daimon-o $*" >> "{log}"\nexit {modelo}\n'
    )
    (repo / "scripts" / "setup-workbench.py").write_text(
        "import pathlib\n"
        "env = pathlib.Path(__file__).resolve().parents[1] / 'services' / 'host' / '.env'\n"
        "env.write_text('DAIMON_API_KEY=prueba\\n')\n"
        f"open({str(log)!r}, 'a').write('setup-workbench\\n')\n",
        encoding="utf-8",
    )
    return repo


def _run(env: dict[str, str], repo: Path, **extra: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["bash", str(repo / "scripts" / "instalar.sh")],
        env={**env, **extra},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_si_falta_una_herramienta_lo_dice_y_no_instala_nada(tmp_path: Path) -> None:
    env = _env(tmp_path, without=("uv",))
    result = _run(env, _fake_clone(tmp_path))
    assert result.returncode == 1
    assert "Faltan en el sistema: uv" in result.stderr
    assert "astral.sh/uv" in result.stderr
    assert _calls(tmp_path) == []


def test_sin_bubblewrap_avisa_que_los_agentes_van_sin_encierro(
    tmp_path: Path,
) -> None:
    env, repo = _env(tmp_path), _fake_clone(tmp_path)
    warned = _run(env, repo, DAIMON_INSTALAR_ARRANCAR="0")
    assert warned.returncode == 0, warned.stderr
    assert "sudo apt install bubblewrap" in warned.stdout
    _stub(tmp_path / "bin" / "bwrap", "exit 1\n")
    forbidden = _run(env, repo, DAIMON_INSTALAR_ARRANCAR="0")
    assert forbidden.returncode == 0 and "bwrap-userns-restrict" in forbidden.stdout
    _stub(tmp_path / "bin" / "bwrap", "exit 0\n")
    assert "AVISO" not in _run(env, repo, DAIMON_INSTALAR_ARRANCAR="0").stdout


def test_con_node_viejo_no_sigue(tmp_path: Path) -> None:
    env = _env(tmp_path)
    _stub(
        tmp_path / "bin" / "node",
        'if [ "$1" = "-p" ]; then echo 18; else echo v18.0.0; fi\n',
    )
    result = _run(env, _fake_clone(tmp_path))
    assert result.returncode == 1
    assert "Node 22" in result.stderr
    assert _calls(tmp_path) == []


def test_desde_un_clon_corre_los_pasos_en_orden_y_prende_el_modelo(
    tmp_path: Path,
) -> None:
    repo = _fake_clone(tmp_path)
    result = _run(_env(tmp_path), repo)
    assert result.returncode == 0, result.stderr
    assert _calls(tmp_path) == [
        "pnpm install --frozen-lockfile",
        "cargo build --release",
        "cargo build --release -p daimon-traje",
        "uv sync --extra workbench",
        "uv run playwright install chromium",
        "setup-workbench",
        "daimon-o instalar",
        "pnpm --filter @daimon/shell build",
        "daimon status [todos]",
        "daimon up [todos]",
        "daimon status [llm,nucleo,hostrs,host,shell]",
    ]
    env_file = (repo / "services" / "host" / ".env").read_text(encoding="utf-8")
    assert "DAIMON_LOCAL_NUCLEO=1" in env_file
    assert "DAIMON_VOICE_SCRIPT=voice:serve:piper" in (
        repo / ".daimon-runtime" / "voice.env"
    ).read_text(encoding="utf-8")
    assert "Estado: prueba" in result.stdout
    assert "conectá uno de la nube" not in result.stdout
    # El buscador caído no hace fallar la instalación: es opcional y se dice.
    assert "son opcionales" in result.stdout
    # No se clona nada: ya estamos en el clon.
    assert not (tmp_path / "daimon").exists()


def test_si_el_modelo_no_entra_sigue_sin_prender_el_nucleo(tmp_path: Path) -> None:
    repo = _fake_clone(tmp_path, modelo=1)
    result = _run(_env(tmp_path), repo)
    assert result.returncode == 0, result.stderr
    assert "Daimon-O no quedó instalado" in result.stdout
    assert "DAIMON_LOCAL_NUCLEO" not in (repo / "services" / "host" / ".env").read_text(
        encoding="utf-8"
    )
    # Sin modelo local también habla.
    assert (repo / ".daimon-runtime" / "voice.env").exists()
    assert _calls(tmp_path)[-1] == "daimon status [hostrs,host,shell]"


def test_sin_modelo_no_lo_instala(tmp_path: Path) -> None:
    result = _run(_env(tmp_path), _fake_clone(tmp_path), DAIMON_INSTALAR_MODELO="0")
    assert result.returncode == 0, result.stderr
    assert "daimon-o instalar" not in _calls(tmp_path)
    assert "conectá uno de la nube" in result.stdout


def test_sin_la_ventana_dice_en_que_direccion_se_abre(tmp_path: Path) -> None:
    result = _run(_env(tmp_path), _fake_clone(tmp_path), DAIMON_INSTALAR_MODELO="0")
    assert "Abrilo en http://localhost:5273" in result.stdout
    assert "menú de aplicaciones" not in result.stdout


def test_si_un_servicio_no_levanta_el_instalador_falla_y_lo_dice(
    tmp_path: Path,
) -> None:
    result = _run(_env(tmp_path), _fake_clone(tmp_path, up=1))
    assert result.returncode == 1
    assert "no levantó entero" in result.stdout


def test_sin_arrancar_no_levanta_nada(tmp_path: Path) -> None:
    result = _run(_env(tmp_path), _fake_clone(tmp_path), DAIMON_INSTALAR_ARRANCAR="0")
    assert result.returncode == 0, result.stderr
    assert not [call for call in _calls(tmp_path) if call.startswith("daimon ")]


def test_el_client_id_de_github_se_anota_sin_pisar_el_que_habia(tmp_path: Path) -> None:
    repo = _fake_clone(tmp_path)
    env = _env(tmp_path)
    first = _run(env, repo, DAIMON_GITHUB_CLIENT_ID="Iv1.primero")
    assert first.returncode == 0, first.stderr
    second = _run(env, repo, DAIMON_GITHUB_CLIENT_ID="Iv1.segundo")
    assert second.returncode == 0, second.stderr
    # setup-workbench (el falso) reescribe el .env; el de verdad conserva lo que había. Lo que se
    # prueba acá es la función: no agrega la clave dos veces ni cambia el valor.
    script = f'source "{SCRIPT}"; f="{tmp_path}/x.env"; agregar_al_env "$f" K uno; agregar_al_env "$f" K dos; cat "$f"'
    out = subprocess.run(
        ["bash", "-c", script],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    assert out.stdout == "K=uno\n"


def test_por_tuberia_clona_la_rama_pedida_y_sigue_con_el_instalador_del_clon(
    tmp_path: Path,
) -> None:
    env = _env(tmp_path)
    marker = tmp_path / "clon-corrio"
    # `git clone … <destino>`: deja un clon con un instalador que sólo deja constancia.
    _stub(
        tmp_path / "bin" / "git",
        f'echo "git $*" >> "{tmp_path}/llamadas.log"\n'
        'dest="${@: -1}"\n'
        'mkdir -p "$dest/scripts"\n'
        f"printf '%s\\n' '#!/usr/bin/env bash' 'echo ok > \"{marker}\"' > \"$dest/scripts/instalar.sh\"\n",
    )
    with SCRIPT.open("rb") as script:
        result = subprocess.run(
            ["bash"],
            stdin=script,
            env={**env, "DAIMON_REF": "rama-x"},
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
    assert result.returncode == 0, result.stderr
    assert marker.exists()
    clone = [call for call in _calls(tmp_path) if call.startswith("git clone")]
    assert len(clone) == 1
    assert "--branch rama-x" in clone[0]
    assert "https://github.com/lucasmella-stack/Daimon.git" in clone[0]
    assert clone[0].endswith(str(tmp_path / "daimon"))


def test_por_tuberia_no_pisa_una_carpeta_que_no_es_un_clon(tmp_path: Path) -> None:
    env = _env(tmp_path)
    destino = tmp_path / "daimon"
    destino.mkdir()
    (destino / "mis-cosas.txt").write_text("no tocar", encoding="utf-8")
    with SCRIPT.open("rb") as script:
        result = subprocess.run(
            ["bash"],
            stdin=script,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
    assert result.returncode == 1
    assert "no es un clon de Daimon" in result.stderr
    assert _calls(tmp_path) == []
    assert (destino / "mis-cosas.txt").read_text(encoding="utf-8") == "no tocar"


def _menu(
    tmp_path: Path, env: dict[str, str], repo: Path, **extra: str
) -> subprocess.CompletedProcess:
    script = f'source "{SCRIPT}"; poner_en_el_menu "{repo}"'
    return subprocess.run(
        ["bash", "-c", script],
        env={**env, **extra},
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def _clon_con_menu(tmp_path: Path, nombre: str) -> Path:
    """Un clon con su lanzador de la app y un instalador de la entrada que anota quién lo llamó."""
    repo = tmp_path / nombre
    (repo / "scripts" / "desktop").mkdir(parents=True)
    (repo / "scripts" / "desktop" / "launch-workbench.sh").write_text(
        "", encoding="utf-8"
    )
    _stub(
        repo / "scripts" / "desktop" / "install-desktop-entry.sh",
        f'echo "menu {nombre}" >> "{tmp_path}/llamadas.log"\n',
    )
    return repo


def _entrada(tmp_path: Path, repo: Path) -> None:
    apps = tmp_path / "home" / ".local" / "share" / "applications"
    apps.mkdir(parents=True, exist_ok=True)
    lanzador = repo / "scripts" / "desktop" / "launch-workbench.sh"
    (apps / "daimon.desktop").write_text(
        f'[Desktop Entry]\nExec=env DAIMON_DESKTOP_BIN="{repo}/bin" "{lanzador}" %U\n',
        encoding="utf-8",
    )


def test_el_menu_que_ya_abre_otra_instalacion_no_se_cambia(tmp_path: Path) -> None:
    env = _env(tmp_path)
    viejo, nuevo = _clon_con_menu(tmp_path, "viejo"), _clon_con_menu(tmp_path, "nuevo")
    _entrada(tmp_path, viejo)
    result = _menu(tmp_path, env, nuevo)
    assert result.returncode == 0, result.stderr
    assert f"El menú ya abre el Daimon de {viejo}" in result.stdout
    assert _calls(tmp_path) == []
    # Pedido a mano, sí.
    assert _menu(tmp_path, env, nuevo, DAIMON_INSTALAR_MENU="1").returncode == 0
    assert _calls(tmp_path) == ["menu nuevo"]


def test_el_menu_se_pone_si_no_hay_o_si_la_otra_instalacion_ya_no_existe(
    tmp_path: Path,
) -> None:
    env = _env(tmp_path)
    nuevo = _clon_con_menu(tmp_path, "nuevo")
    assert _menu(tmp_path, env, nuevo).returncode == 0  # sin entrada previa
    _entrada(tmp_path, nuevo)
    assert (
        _menu(tmp_path, env, nuevo).returncode == 0
    )  # la entrada ya es la de esta instalación
    borrado = _clon_con_menu(tmp_path, "borrado")
    _entrada(tmp_path, borrado)
    shutil.rmtree(borrado)
    assert (
        _menu(tmp_path, env, nuevo).returncode == 0
    )  # la entrada apunta a algo que ya no está
    assert _calls(tmp_path) == ["menu nuevo"] * 3


def test_con_otro_daimon_corriendo_lo_dice_y_no_levanta_nada(tmp_path: Path) -> None:
    repo = _fake_clone(tmp_path)
    log = tmp_path / "llamadas.log"
    # `status` encuentra el puerto de la app en manos de otro Daimon.
    _stub(
        repo / "scripts" / "daimon",
        f'echo "daimon $*" >> "{log}"\n'
        'echo "  ✗ app (shell)    :5273  lo ocupa otro Daimon (PID 4242, en /home/alguien/daimon-viejo)"\n'
        "exit 1\n",
    )
    result = _run(_env(tmp_path), repo)
    assert result.returncode == 0, result.stdout + result.stderr
    assert (
        "ya hay otro Daimon corriendo desde /home/alguien/daimon-viejo."
        in result.stdout
    )
    assert "/home/alguien/daimon-viejo/scripts/daimon down" in result.stdout
    assert "no levantó entero" not in result.stdout
    # Se mira y no se levanta nada: dos hosts vivos a la vez es lo que se quiere evitar.
    assert [call for call in _calls(tmp_path) if call.startswith("daimon ")] == [
        "daimon status"
    ]


def test_a_clean_machine_gets_the_port_everything_else_expects(monkeypatch) -> None:
    """Elegía el 8080 si estaba libre: el puerto que más programas usan, y ninguno de los valores por defecto de Daimon."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("setup_workbench", ROOT / "scripts" / "setup-workbench.py")
    assert spec and spec.loader
    setup = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "setup_workbench", setup)
    spec.loader.exec_module(setup)
    monkeypatch.setattr(setup, "_port_available", lambda port: True)
    assert setup._choose_host_port({}) == 8180
    assert setup._choose_host_port({"DAIMON_HOST_PORT": "8080"}) == 8080
    monkeypatch.setattr(setup, "_port_available", lambda port: port != 8180)
    assert setup._choose_host_port({}) == 8280
