"""La carpeta de datos de la persona: dónde vive, la mudanza desde el clon y el candado del host."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

from daimon_host import datos, paths
from daimon_host.datos import DataDirBusy, MigrationError, acquire_host_lock, launcher_data_dir, migrate, user_data_dir

HOST_ROOT = Path(__file__).resolve().parents[1]


def _database(path: Path, rows: list[tuple[str, str]], *, wal: bool = False) -> None:
    conn = sqlite3.connect(path)
    if wal:
        # Como las bases de verdad: lo último queda en el `-wal` hasta el próximo checkpoint.
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA wal_autocheckpoint=0")
    conn.execute("CREATE TABLE IF NOT EXISTS rag_source (id TEXT PRIMARY KEY, storage_path TEXT)")
    conn.executemany("INSERT INTO rag_source VALUES (?, ?)", rows)
    conn.commit()
    conn.close()


def _rows(path: Path) -> list[tuple[str, str]]:
    conn = sqlite3.connect(path)
    try:
        return conn.execute("SELECT id, storage_path FROM rag_source ORDER BY id").fetchall()
    finally:
        conn.close()


def _digest(root: Path) -> dict[str, str]:
    return {
        str(path.relative_to(root)): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file() and not path.name.endswith(("-wal", "-shm"))
    }


@pytest.fixture()
def clon(tmp_path: Path) -> Path:
    """Un `.daimon-runtime` como el de una instalación en uso: datos de la persona y cosas del clon."""
    source = tmp_path / "clon" / ".daimon-runtime"
    (source / "project-sources" / "p1").mkdir(parents=True)
    (source / "project-sources" / "p1" / "doc.pdf").write_bytes(b"pdf")
    (source / "artifacts" / "run_1").mkdir(parents=True)
    (source / "artifacts" / "run_1" / "t.patch").write_text("diff", encoding="utf-8")
    (source / "senses.json").write_text('{"vista": "local"}', encoding="utf-8")
    _database(source / "chats.db", [("c1", "hola"), ("c2", "chau")], wal=True)
    _database(
        source / "projects.db",
        [
            ("adentro", str(source / "project-sources" / "p1" / "doc.pdf")),
            ("afuera", "/otra/carpeta/doc.pdf"),
            ("parecida", str(source) + "-vieja/doc.pdf"),
        ],
    )
    # Lo de la instalación, que no se muda.
    (source / "run").mkdir()
    (source / "run" / "host.log").write_text("registro", encoding="utf-8")
    (source / "nucleo.env").write_text("DAIMON_CHARLA_GPU_LAYERS=99\n", encoding="utf-8")
    (source / "worktrees" / "w1").mkdir(parents=True)
    return source


def test_la_carpeta_del_usuario_segun_el_sistema(tmp_path: Path) -> None:
    home = tmp_path / "home"
    assert user_data_dir({}, "linux", home) == home / ".local" / "share" / "daimon"
    assert user_data_dir({"XDG_DATA_HOME": "/datos"}, "linux", home) == Path("/datos/daimon")
    assert user_data_dir({"LOCALAPPDATA": "C:/Users/a/AppData/Local"}, "win32", home) == Path(
        "C:/Users/a/AppData/Local/Daimon"
    )
    assert user_data_dir({}, "win32", home) == home / "AppData" / "Local" / "Daimon"
    assert user_data_dir({}, "darwin", home) == home / "Library" / "Application Support" / "Daimon"


def test_el_lanzador_da_la_carpeta_del_usuario_a_una_instalacion_y_la_propia_a_una_rama(tmp_path: Path) -> None:
    instalacion, rama = tmp_path / "instalacion", tmp_path / "rama"
    (instalacion / ".git").mkdir(parents=True)
    rama.mkdir()
    (rama / ".git").write_text("gitdir: /otro/.git/worktrees/rama\n", encoding="utf-8")
    env = {"XDG_DATA_HOME": str(tmp_path / "xdg")}
    assert launcher_data_dir(instalacion, env) == tmp_path / "xdg" / "daimon"
    # Código de una rama no toca los datos de verdad.
    assert launcher_data_dir(rama, env) == rama / ".daimon-runtime"
    # Lo pedido a mano manda en los dos casos.
    assert launcher_data_dir(rama, {**env, "DAIMON_DATA_DIR": str(tmp_path / "x")}) == tmp_path / "x"
    assert launcher_data_dir(instalacion, {**env, "DAIMON_DATA_DIR": str(tmp_path / "x")}) == tmp_path / "x"


def test_la_mudanza_copia_los_datos_los_verifica_y_no_toca_el_origen(clon: Path, tmp_path: Path) -> None:
    target = tmp_path / "datos"
    antes = _digest(clon)

    report = migrate(clon, target)

    assert report.status == "hecha"
    assert sorted(report.items) == ["artifacts", "chats.db", "project-sources", "projects.db", "senses.json"]
    assert report.rows == {"chats.db": 2, "projects.db": 3}
    # Los datos, enteros (lo del WAL incluido).
    assert _rows(target / "chats.db") == [("c1", "hola"), ("c2", "chau")]
    assert (target / "project-sources" / "p1" / "doc.pdf").read_bytes() == b"pdf"
    assert (target / "artifacts" / "run_1" / "t.patch").read_text(encoding="utf-8") == "diff"
    assert json.loads((target / "senses.json").read_text(encoding="utf-8")) == {"vista": "local"}
    # Lo de la instalación no se muda.
    assert not (target / "run").exists()
    assert not (target / "nucleo.env").exists()
    assert not (target / "worktrees").exists()
    assert not (target / datos.STAGING).exists()
    # El origen queda como estaba, más la nota.
    assert (clon / "DATOS-MUDADOS.txt").read_text(encoding="utf-8").count(str(target.resolve())) == 1
    (clon / "DATOS-MUDADOS.txt").unlink()
    assert _digest(clon) == antes
    marker = json.loads((target / datos.MARKER).read_text(encoding="utf-8"))
    assert marker["origen"] == str(clon.resolve())
    assert marker["filas"] == {"chats.db": 2, "projects.db": 3}


def test_la_mudanza_reescribe_solo_las_rutas_que_apuntaban_a_la_carpeta_vieja(clon: Path, tmp_path: Path) -> None:
    target = tmp_path / "datos"
    report = migrate(clon, target)
    assert report.rewritten == {"projects.db:rag_source.storage_path": 1}
    assert _rows(target / "projects.db") == [
        ("adentro", str(target.resolve() / "project-sources" / "p1" / "doc.pdf")),
        ("afuera", "/otra/carpeta/doc.pdf"),
        # Empieza igual pero es otra carpeta: no se toca.
        ("parecida", str(clon.resolve()) + "-vieja/doc.pdf"),
    ]
    # Y la ruta reescrita existe de verdad.
    assert Path(_rows(target / "projects.db")[0][1]).is_file()


def test_la_mudanza_se_hace_una_sola_vez(clon: Path, tmp_path: Path) -> None:
    target = tmp_path / "datos"
    assert migrate(clon, target).status == "hecha"
    # Lo que se escriba después en el clon ya no pisa los datos mudados.
    _database(clon / "chats.db", [("c3", "tarde")])
    assert migrate(clon, target).status == "ya-estaba"
    assert _rows(target / "chats.db") == [("c1", "hola"), ("c2", "chau")]


def test_si_la_carpeta_ya_tiene_datos_de_otra_instalacion_no_se_pisan(clon: Path, tmp_path: Path) -> None:
    target = tmp_path / "datos"
    target.mkdir()
    _database(target / "chats.db", [("otro", "de otra instalación")])
    report = migrate(clon, target)
    assert report.status == "ocupada"
    assert _rows(target / "chats.db") == [("otro", "de otra instalación")]
    assert not (target / "projects.db").exists()
    assert not (clon / "DATOS-MUDADOS.txt").exists()


def test_sin_datos_que_mudar_queda_una_carpeta_nueva_y_marcada(tmp_path: Path) -> None:
    source, target = tmp_path / "clon" / ".daimon-runtime", tmp_path / "datos"
    source.mkdir(parents=True)
    assert migrate(source, target).status == "nueva"
    assert json.loads((target / datos.MARKER).read_text(encoding="utf-8"))["origen"] is None
    assert not (source / "DATOS-MUDADOS.txt").exists()


def test_con_los_datos_en_el_clon_no_se_muda_nada(clon: Path) -> None:
    antes = _digest(clon)
    assert migrate(clon, clon).status == "sin-cambio"
    assert _digest(clon) == antes


def test_si_una_base_esta_rota_no_queda_nada_a_medias(clon: Path, tmp_path: Path) -> None:
    target = tmp_path / "datos"
    (clon / "bots.db").write_bytes(b"esto no es una base de datos" * 200)
    with pytest.raises(MigrationError):
        migrate(clon, target)
    # Ni datos parciales ni marca: el próximo arranque lo vuelve a intentar y el host no arranca vacío.
    assert [path.name for path in target.iterdir()] == []
    assert not (clon / "DATOS-MUDADOS.txt").exists()


def test_la_mudanza_saca_del_env_la_ruta_que_apuntaba_adentro_del_clon(clon: Path, tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    legacy = f"DAIMON_AGENT_KERNEL_DB={clon.resolve() / 'agent-kernel.db'}\n"
    env_file.write_text(f"DAIMON_API_KEY=secreta\n{legacy}DAIMON_HOST_PORT=8180\n", encoding="utf-8")
    env_file.chmod(0o600)

    report = migrate(clon, tmp_path / "datos", env_file=env_file)

    assert report.env_changed == ["DAIMON_AGENT_KERNEL_DB"]
    assert env_file.read_text(encoding="utf-8") == "DAIMON_API_KEY=secreta\nDAIMON_HOST_PORT=8180\n"
    assert env_file.stat().st_mode & 0o777 == 0o600
    backup = tmp_path / ".env.antes-de-mudar-datos"
    assert legacy in backup.read_text(encoding="utf-8")
    assert backup.stat().st_mode & 0o777 == 0o600


def test_una_ruta_puesta_a_mano_en_el_env_no_se_toca(clon: Path, tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    contenido = "DAIMON_AGENT_KERNEL_DB=/mi/disco/kernel.db\nDAIMON_HOST_PORT=8180\n"
    env_file.write_text(contenido, encoding="utf-8")
    report = migrate(clon, tmp_path / "datos", env_file=env_file)
    assert report.env_changed == []
    assert env_file.read_text(encoding="utf-8") == contenido
    assert not (tmp_path / ".env.antes-de-mudar-datos").exists()


def test_un_segundo_host_no_puede_tomar_la_misma_carpeta(tmp_path: Path) -> None:
    lock = acquire_host_lock(tmp_path / "datos")
    try:
        otro = subprocess.run(
            [
                sys.executable,
                "-c",
                "import sys; from pathlib import Path; from daimon_host.datos import acquire_host_lock, DataDirBusy\n"
                "try:\n    acquire_host_lock(Path(sys.argv[1]))\nexcept DataDirBusy as exc:\n    print(exc); sys.exit(3)\n",
                str(tmp_path / "datos"),
            ],
            cwd=HOST_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        assert otro.returncode == 3, otro.stderr
        assert f"PID {os.getpid()}" in otro.stdout
        with pytest.raises(DataDirBusy):
            acquire_host_lock(tmp_path / "datos")
    finally:
        lock.close()
    # Liberado, el siguiente la toma.
    acquire_host_lock(tmp_path / "datos").close()


def test_preparar_imprime_solo_la_carpeta_y_muda(clon: Path, tmp_path: Path) -> None:
    # El módulo de verdad, con un clon de mentira: `preparar` muda desde el `.daimon-runtime` del
    # repo en que vive, así que se le cambia la raíz por la variable de entorno del proceso hijo.
    target = tmp_path / "datos"
    guion = (
        "import sys; from pathlib import Path; from daimon_host import datos\n"
        "datos.DAIMON_RUNTIME = Path(sys.argv[1])\n"
        "sys.exit(datos.main(['preparar']))\n"
    )
    env = {**os.environ, "DAIMON_DATA_DIR": str(target)}
    hecho = subprocess.run(
        [sys.executable, "-c", guion, str(clon)],
        cwd=HOST_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert hecho.returncode == 0, hecho.stderr
    assert hecho.stdout.strip() == str(target.resolve())
    assert "datos mudados" in hecho.stderr
    assert _rows(target / "chats.db") == [("c1", "hola"), ("c2", "chau")]

    (clon / "phone.db").write_bytes(b"rota" * 500)
    otro = tmp_path / "otro-destino"
    falla = subprocess.run(
        [sys.executable, "-c", guion, str(clon)],
        cwd=HOST_ROOT,
        env={**env, "DAIMON_DATA_DIR": str(otro)},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    # Sin carpeta por la salida estándar: el lanzador no arranca el host.
    assert falla.returncode == 1
    assert falla.stdout.strip() == ""
    assert "no se pudieron mudar los datos" in falla.stderr


def test_sin_la_variable_los_datos_son_los_del_clon(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("DAIMON_DATA_DIR", raising=False)
    assert paths.data_dir() == paths.DAIMON_RUNTIME
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "d"))
    assert paths.data_dir() == tmp_path / "d"


def test_lo_guardado_en_las_bases_vale_este_donde_este_la_carpeta(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "d"))
    target = tmp_path / "d" / "artifacts" / "run_1" / "t.patch"
    # Se escribe con el nombre histórico de la carpeta: lo guardado antes de la mudanza sigue valiendo.
    assert paths.data_uri(target) == ".daimon-runtime/artifacts/run_1/t.patch"
    assert paths.resolve_data_uri(".daimon-runtime/artifacts/run_1/t.patch") == target.resolve()
    # Otra ruta relativa es del clon (un workspace, por ejemplo), y una absoluta se respeta.
    assert paths.resolve_data_uri("repos/mi-proyecto") == (paths.DAIMON_ROOT / "repos" / "mi-proyecto").resolve()
    assert paths.resolve_data_uri("/tmp/x") == Path("/tmp/x").resolve()
    # Sin la variable, es exactamente lo de antes.
    monkeypatch.delenv("DAIMON_DATA_DIR")
    assert paths.resolve_data_uri(".daimon-runtime/artifacts/a") == (paths.DAIMON_RUNTIME / "artifacts" / "a").resolve()


def test_todos_los_almacenes_de_la_persona_siguen_a_la_carpeta_de_datos(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from daimon_host import device_store, project_rag, senses
    from daimon_host.agent_context import AgentContextStore
    from daimon_host.agent_kernel._base import default_kernel_path
    from daimon_host.bots import store as bots
    from daimon_host.chats import store as chats
    from daimon_host.phone import store as phone

    data = tmp_path / "d"
    for variable in (
        "DAIMON_CHATS_DB", "DAIMON_BOTS_DB", "DAIMON_PHONE_DB", "DAIMON_AGENT_KERNEL_DB", "DAIMON_PROJECTS_DB",
        "DAIMON_PROJECTS_DATA_DIR", "DAIMON_MONKEYGRAB_DATA_DIR", "DAIMON_SENSES_CONFIG", "DAIMON_DEVICES_PATH",
    ):  # fmt: skip
        monkeypatch.delenv(variable, raising=False)
    monkeypatch.setenv("DAIMON_DATA_DIR", str(data))

    resueltos = {
        "chats.db": chats.default_chats_path(),
        "bots.db": bots.default_bots_path(),
        "phone.db": phone.default_phone_path(),
        "agent-kernel.db": default_kernel_path(),
        "projects.db": project_rag.default_projects_db_path(),
        "project-sources": project_rag.default_projects_data_dir(),
        "monkeygrab": project_rag.default_corpus_root(),
        "senses.json": senses.senses_config(),
        "devices.json": device_store._default_path(),
        "context": AgentContextStore().root,
    }
    for nombre, ruta in resueltos.items():
        assert Path(ruta).resolve() == (data / nombre).resolve(), nombre
    # Y los nombres que este módulo muda son los que el host usa: una base nueva que no esté en
    # la lista quedaría en el clon sin que nadie lo note.
    assert set(resueltos) - {"context", "project-sources", "monkeygrab"} == {*datos.DATA_DATABASES, *datos.DATA_FILES}
    assert {"context", "project-sources", "monkeygrab", "artifacts"} == set(datos.DATA_DIRECTORIES)


def test_el_host_no_abre_nada_si_la_carpeta_de_datos_ya_tiene_duenio(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from daimon_host import server

    monkeypatch.setenv("DAIMON_DATA_DIR", str(tmp_path / "datos"))
    ocupante = acquire_host_lock(tmp_path / "datos")

    def no_deberia(*_args, **_kwargs):
        raise AssertionError("el host siguió arrancando con la carpeta de datos tomada")

    # Ni misMEM, ni las puertas, ni la app: el candado va antes que todo.
    for nombre in ("load_mismem_mcp_config", "start_mismem_viewer_gate", "start_d_control_gate", "create_app"):
        monkeypatch.setattr(server, nombre, no_deberia)
    try:
        with pytest.raises(SystemExit) as salida:
            server.run(port=0)
    finally:
        ocupante.close()
    assert f"PID {os.getpid()}" in str(salida.value)
    assert "DAIMON_DATA_DIR" in str(salida.value)
