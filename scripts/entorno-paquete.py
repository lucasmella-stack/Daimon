"""El `.env` de Daimon instalado, la primera vez: sus puertos y dónde vive lo de la persona.

    entorno-paquete.py <services/host/.env> <carpeta de la persona> <whisper-server>

Lo corren el lanzador del .deb y la ventana de Windows. Los puertos son los de Daimon o, si alguno está
ocupado, el primer juego libre: no choca con un Daimon corrido desde el clon ni con otro programa.
Las claves las agrega después `setup-workbench.py`.
"""

from __future__ import annotations

import os
import shlex
import socket
import sys
from pathlib import Path

PORTS = {
    "DAIMON_LLM_PORT": 18000,
    "DAIMON_WHISPER_PORT": 18001,
    "DAIMON_HELPER_PORT": 18002,
    "DAIMON_NUCLEO_PORT": 18005,
    "DAIMON_O_PORT": 18010,
    "DAIMON_HOST_PYTHON_PORT": 18082,
    "DAIMON_EMBED_PORT": 18091,
    "DAIMON_HOST_PORT": 18180,
    "DAIMON_MISMEM_VIEWER_PORT": 18183,
    "DAIMON_D_CONTROL_PORT": 18184,
    "DAIMON_PHONE_PORT": 18190,
    "DAIMON_VOICE_PORT": 17869,
}


def free(port: int) -> bool:
    with socket.socket() as probe:
        # En Windows `SO_REUSEADDR` deja tomar un puerto ocupado: ahí se pide tenerlo solo.
        probe.setsockopt(
            socket.SOL_SOCKET,
            getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR),
            1,
        )
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
        return True


def quote(value: str) -> str:
    """Como lo leen bash, Python y PowerShell. PowerShell no entiende la forma de bash para una ruta con apóstrofo."""
    return f'"{value}"' if os.name == "nt" and "'" in value else shlex.quote(value)


def values(home: Path, whisper: Path) -> dict[str, str]:
    shift = next(
        (
            n
            for n in range(0, 10_000, 1000)
            if all(free(port + n) for port in PORTS.values())
        ),
        0,
    )
    ports = {key: str(port + shift) for key, port in PORTS.items()}
    return ports | {
        "DAIMON_VOICE_URL": f"http://127.0.0.1:{ports['DAIMON_VOICE_PORT']}",
        "DAIMON_WHISPER_URL": f"http://127.0.0.1:{ports['DAIMON_WHISPER_PORT']}",
        "DAIMON_EMBED_URL": f"http://127.0.0.1:{ports['DAIMON_EMBED_PORT']}/v1/embeddings",
        "DAIMON_WHISPER_BIN": str(whisper),
        "DAIMON_DATA_DIR": str(home / "datos"),
        "DAIMON_CONFIG_DIR": str(home / "config"),
        "DAIMON_AUTH_DB": str(home / "datos" / "auth.sqlite3"),
    }


def main(target: Path, home: Path, whisper: Path) -> None:
    for folder in (home, home / "datos", home / "config"):
        folder.mkdir(parents=True, exist_ok=True)
        folder.chmod(0o700)
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".parcial")
    partial.write_text(
        "".join(
            f"{key}={quote(value)}\n" for key, value in values(home, whisper).items()
        ),
        encoding="utf-8",
    )
    partial.chmod(0o600)
    partial.replace(target)


if __name__ == "__main__":
    main(*(Path(argument) for argument in sys.argv[1:4]))
