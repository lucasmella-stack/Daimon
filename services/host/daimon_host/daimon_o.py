"""Armar Daimon-O en una máquina: evaluar, bajar y dejar escrita la configuración de sus dos motores.

Lo usa `scripts/daimon-o`. Sólo biblioteca estándar: corre con el `python3` del sistema, sin el
entorno del host, para que cualquiera pueda instalar Daimon-O sin instalar Daimon entero.

Daimon-O son dos procesos de llama-server: el núcleo (charla, lectura de capturas y descripción de
imágenes, `scripts/start-nucleo.sh`) y el de código (Mellum, `scripts/start-llm.sh`). Acá se escriben
los dos archivos de variables que esos lanzadores ya leen; nunca se pisa uno que ya exista.

Sin una placa NVIDIA que alcance, Daimon-O puede correr sólo con el procesador (`--sin-placa`): los
mismos cuatro modelos, más lento. `evaluar` lo avisa con su código de salida y el script lo ofrece.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import shlex
import shutil
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from . import model_download
from .hardware import HardwareProfile, probe
from .model_catalog import (
    CATALOG,
    DISK_MARGIN_GB,
    LADDERS,
    CatalogFile,
    CatalogModel,
    Rung,
    catalog_model,
    catalog_report,
    escalera_report,
    gguf_index,
    models_root,
)
from .procesos import swap

MODEL_ID = "daimon-o"
NUCLEO_ENV = "nucleo.env"
CODE_ENV = "local-model.codigo.env"
#: La primera línea de los archivos que escribe el traje. Un archivo sin ella es de quien lo afinó.
MARCA = "# Escrito por el traje"
PERFIL = "perfil-maquina.json"
#: Variable que marca un papel apagado a mano en el traje: el lanzador no levanta su modelo.
APAGADO_VARIABLE = {
    "charla": "DAIMON_CHARLA_APAGADO",
    "capturas": "DAIMON_OCR_APAGADO",
    "imagenes": "DAIMON_VISTA_APAGADO",
    "codigo": "DAIMON_LLM_APAGADO",
}
#: Los defaults de `scripts/start-nucleo.sh`: si el perfil los trae, no se escriben (el archivo queda
#: igual que hoy para una máquina con los números de referencia).
_DEFAULT_CHARLA_THREADS = 6
_DEFAULT_VISION_THREADS = 3
_DEFAULT_CHARLA_CTX = 8192
#: Lo que devuelve `evaluar` cuando la placa no alcanza pero el procesador sí: el script lo ofrece.
EXIT_CPU_ONLY = 3
#: Lo que devuelve `bajar`: 0 si quedó bajado (o ya estaba), 4 si no hay disco, 5 si falló la red o
#: la huella, y 2 si el modelo no existe en el catálogo.
EXIT_NO_DISK = 4
EXIT_DOWNLOAD_FAILED = 5
EXIT_UNKNOWN_MODEL = 2

#: Los archivos del catálogo, por el papel que cumplen en Daimon-O.
_ROLES = {
    "DAIMON_CHARLA_GGUF": "gemma-4-E2B_q4_0-it.gguf",
    "DAIMON_OCR_GGUF": "GLM-OCR-Q8_0.gguf",
    "DAIMON_OCR_MMPROJ": "mmproj-GLM-OCR-Q8_0.gguf",
    "DAIMON_VISTA_GGUF": "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
    "DAIMON_VISTA_MMPROJ": "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
    "DAIMON_LLM_GGUF": "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf",
}


def _model() -> CatalogModel:
    model = catalog_model(MODEL_ID)
    if model is None:
        raise LookupError("el catálogo no tiene a Daimon-O")
    return model


def locate(model: CatalogModel, root: Path, index: dict[str, list[Path]] | None = None) -> dict[str, Path]:
    """Dónde está cada archivo del modelo bajo `root`, con su nombre o un alias. Los que faltan no
    figuran, y tampoco los que no pesan lo que dice el catálogo: una copia cortada no sirve.

    `index` es la pasada por la carpeta ya hecha (`gguf_index`), para no repetirla por modelo."""
    by_name = gguf_index(root) if index is None else index
    found: dict[str, Path] = {}
    for file in model.files:
        candidates = [path for name in (file.name, *file.aliases) for path in by_name.get(name, [])]
        whole = next((path for path in candidates if not file.size or path.stat().st_size == file.size), None)
        if whole is not None:
            found[file.name] = whole
    return found


@dataclass(frozen=True)
class MachineProfile:
    """Los números de los dos motores que dependen de la máquina: memoria de la placa, hilos y cómo
    conviven el núcleo y Mellum. Cada máquina afinada tiene el suyo; los archivos de cada papel y lo
    que no depende del equipo son de Daimon-O y no cambian."""

    name: str
    #: Capas de la charla en la placa (99: todas; 0: por el procesador).
    charla_gpu_layers: int
    ctx: int
    #: Hilos de Mellum: los del equipo menos `spare_threads`, sin pasar de `max_threads` ni bajar de 2.
    max_threads: int
    spare_threads: int
    gpu_layers: int
    #: Capas de expertos de Mellum que se quedan en la memoria del procesador. Sin placa, ninguna
    #: que apartar: `None` y la variable no se escribe.
    n_cpu_moe: int | None
    ubatch: int
    draft_type: str
    draft_tokens: int
    checkpoint_min_step: int
    #: Hilos de la charla y de CADA modelo de visión. `None`: los que trae `start-nucleo.sh`.
    charla_threads: int | None = None
    vision_threads: int | None = None
    #: Ventana de la charla. `None`: la de `start-nucleo.sh` (8192).
    charla_ctx: int | None = None

    def threads(self, cores: int) -> int:
        return max(2, min(self.max_threads, cores - self.spare_threads))


#: La máquina de referencia: GTX 1650 de 4 GB y 12 hilos (`docs/guides/motor-mellum-codigo.md` y
#: `vision-chica.md`).
REFERENCE = MachineProfile(
    name="gtx-1650-4gb",
    # La charla en la placa, al lado de Mellum: lee ~3× más rápido y entra en 4 GB si él deja
    # 28 capas de expertos en la memoria.
    charla_gpu_layers=99,
    ctx=32768,
    max_threads=8,
    spare_threads=4,
    gpu_layers=99,
    n_cpu_moe=28,
    ubatch=512,
    # La cabeza MTP viene dentro del archivo: adelanta de a una palabra.
    draft_type="draft-mtp,ngram-mod",
    draft_tokens=1,
    checkpoint_min_step=256,
)


def _system_cpuinfo() -> str:
    try:
        return Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _allowed_cpus() -> set[int] | None:
    """Los procesadores que este proceso puede usar; `None` si el sistema no lo dice."""
    try:
        return set(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        return None


def physical_cores(cpuinfo: str | None = None, *, logical: int | None = None, allowed: set[int] | None = None) -> int:
    """Los núcleos de verdad que este proceso puede usar, sin contar dos veces los que tienen dos
    hilos: generando, el segundo hilo de un núcleo no suma. Sale de `/proc/cpuinfo`, mirando sólo
    los procesadores permitidos (`allowed`): un contenedor ve ahí el equipo entero aunque le hayan
    dado unos pocos. Sin esos datos, lo que diga el sistema."""
    if cpuinfo is None:
        cpuinfo = _system_cpuinfo()
        if allowed is None:
            allowed = _allowed_cpus()
    seen: set[tuple[str, str]] = set()
    for block in cpuinfo.split("\n\n"):
        fields = {key.strip(): value.strip() for key, _, value in (line.partition(":") for line in block.splitlines())}
        if "core id" not in fields:
            continue
        if allowed is not None and fields.get("processor", "").isdigit() and int(fields["processor"]) not in allowed:
            continue
        seen.add((fields.get("physical id", "0"), fields["core id"]))
    if seen:
        return len(seen)
    if logical is None:
        logical = len(allowed) if allowed else (os.cpu_count() or 1)
    return max(1, logical)


def cpu_profile(cores: int) -> MachineProfile:
    """Daimon-O sólo con el procesador, para un equipo de `cores` núcleos físicos. Nada va a la
    placa; los hilos siguen la proporción de la máquina de referencia (charla: los núcleos; visión:
    la mitad para cada uno de los dos, que trabajan a la vez), con tope en 16 porque más hilos no
    escriben más rápido: manda la memoria. Sin medir en un equipo sin placa."""
    return MachineProfile(
        name="solo-procesador",
        charla_gpu_layers=0,
        ctx=REFERENCE.ctx,
        max_threads=16,
        spare_threads=0,
        gpu_layers=0,
        n_cpu_moe=None,
        ubatch=REFERENCE.ubatch,
        draft_type=REFERENCE.draft_type,
        draft_tokens=REFERENCE.draft_tokens,
        checkpoint_min_step=REFERENCE.checkpoint_min_step,
        charla_threads=max(2, min(16, cores)),
        vision_threads=max(2, min(8, cores // 2)),
    )


def engine_envs(
    paths: dict[str, Path], llama_bin: Path, *, cores: int, root: Path, profile: MachineProfile = REFERENCE
) -> dict[str, dict[str, str]]:
    """Las variables de los dos motores, con los números del perfil de la máquina."""
    missing = [name for name in _ROLES.values() if name not in paths]
    if missing:
        raise ValueError(f"Faltan archivos de Daimon-O: {', '.join(missing)}")
    role = {key: str(paths[name]) for key, name in _ROLES.items()}
    return _envs(role, llama_bin, cores=cores, root=root, profile=profile)


def _envs(
    role: dict[str, str],
    llama_bin: Path,
    *,
    cores: int,
    root: Path,
    profile: MachineProfile,
    apagados: frozenset[str] = frozenset(),
) -> dict[str, dict[str, str]]:
    """Las variables de los dos motores a partir de la ruta de cada variable de archivo (`role`).
    Una variable que no viene (un papel apagado) no se escribe; `apagados` son las marcas
    `*_APAGADO=1` de los papeles apagados (`APAGADO_VARIABLE`), que el lanzador respeta."""
    nucleo = {
        "DAIMON_NUCLEO_BIN": str(llama_bin),
        **{key: value for key, value in role.items() if key != "DAIMON_LLM_GGUF"},
        "DAIMON_CHARLA_GPU_LAYERS": str(profile.charla_gpu_layers),
        **{flag: "1" for flag in apagados if flag != "DAIMON_LLM_APAGADO"},
    }
    if profile.charla_threads is not None:
        nucleo["DAIMON_CHARLA_THREADS"] = str(profile.charla_threads)
    if profile.vision_threads is not None:
        nucleo["DAIMON_NUCLEO_THREADS"] = str(profile.vision_threads)
    if profile.charla_ctx is not None:
        nucleo["DAIMON_CHARLA_CTX"] = str(profile.charla_ctx)
    code = {
        "DAIMON_LLAMA_BIN": str(llama_bin),
        **({"DAIMON_LLM_GGUF": role["DAIMON_LLM_GGUF"]} if "DAIMON_LLM_GGUF" in role else {}),
        **({"DAIMON_LLM_APAGADO": "1"} if "DAIMON_LLM_APAGADO" in apagados else {}),
        "DAIMON_LLM_ALIAS": "mellum2.1",
        "DAIMON_LLM_MMPROJ": "none",
        "DAIMON_SLOT_PATH": str(root / "slots_mellum2.1"),
        "DAIMON_CTX": str(profile.ctx),
        "DAIMON_THREADS": str(profile.threads(cores)),
        "DAIMON_GPU_LAYERS": str(profile.gpu_layers),
        **({} if profile.n_cpu_moe is None else {"DAIMON_N_CPU_MOE": str(profile.n_cpu_moe)}),
        "DAIMON_UBATCH": str(profile.ubatch),
        "DAIMON_DRAFT_TYPE": profile.draft_type,
        "DAIMON_DRAFT_TOKENS": str(profile.draft_tokens),
        "DAIMON_CHECKPOINT_MIN_STEP": str(profile.checkpoint_min_step),
        "DAIMON_LLM_THINKING": "1",
    }
    return {NUCLEO_ENV: nucleo, CODE_ENV: code}


def _si_no_es(valor: int | None, default: int) -> int | None:
    return None if valor is None or valor == default else valor


def machine_profile_from(perfil: dict) -> MachineProfile:
    """Los números de la máquina según el perfil del traje. Lo que no depende del equipo (draft,
    checkpoint) sale de `REFERENCE`, y un papel que no viene usa el valor de `REFERENCE`."""
    papeles = perfil.get("papeles") or {}

    def perillas(papel: str) -> dict | None:
        entrada = papeles.get(papel)
        return entrada.get("perillas") if entrada else None

    charla, codigo = perillas("charla"), perillas("codigo")
    vision = [p for p in (perillas("capturas"), perillas("imagenes")) if p]
    if codigo:
        # Mellum usa sus hilos tal cual: el máximo es esos hilos y no se resta nada.
        max_threads, spare = codigo["hilos"], 0
    else:
        max_threads, spare = REFERENCE.max_threads, REFERENCE.spare_threads
    return MachineProfile(
        name="perfil-del-traje",
        charla_gpu_layers=charla["capas_placa"] if charla else REFERENCE.charla_gpu_layers,
        ctx=codigo["ctx"] if codigo else REFERENCE.ctx,
        max_threads=max_threads,
        spare_threads=spare,
        gpu_layers=codigo["capas_placa"] if codigo else REFERENCE.gpu_layers,
        n_cpu_moe=codigo.get("n_cpu_moe") if codigo else REFERENCE.n_cpu_moe,
        ubatch=codigo["ubatch"] if codigo else REFERENCE.ubatch,
        draft_type=REFERENCE.draft_type,
        draft_tokens=REFERENCE.draft_tokens,
        checkpoint_min_step=REFERENCE.checkpoint_min_step,
        charla_threads=_si_no_es(charla["hilos"] if charla else None, _DEFAULT_CHARLA_THREADS),
        vision_threads=_si_no_es(max((p["hilos"] for p in vision), default=None), _DEFAULT_VISION_THREADS),
        charla_ctx=_si_no_es(charla["ctx"] if charla else None, _DEFAULT_CHARLA_CTX),
    )


def _puesto(papel: str, rank: int) -> Rung:
    rung = next((r for r in LADDERS.get(papel, ()) if r.rank == rank), None)
    if rung is None:
        raise ValueError(f"No hay en la escalera de {papel} un puesto {rank}")
    return rung


def _archivo_del_catalogo(nombre: str) -> CatalogFile | None:
    return next((f for model in CATALOG for f in model.files if f.name == nombre), None)


def _hallar(nombre: str, index: dict[str, list[Path]]) -> Path | None:
    """Dónde está el archivo con su nombre o un alias, del tamaño que dice el catálogo."""
    file = _archivo_del_catalogo(nombre)
    if file is None:
        return None
    for name in (file.name, *file.aliases):
        for path in index.get(name, []):
            if not file.size or path.stat().st_size == file.size:
                return path
    return None


def role_paths_from(perfil: dict, index: dict[str, list[Path]]) -> dict[str, Path]:
    """Variable de archivo → ruta, de los papeles que corren (no apagados). Cada papel se resuelve por
    (papel, rank) en la escalera, no por el modelo: Daimon-O cubre cuatro papeles. Falta un archivo,
    `ValueError`."""
    found: dict[str, Path] = {}
    for papel, entrada in (perfil.get("papeles") or {}).items():
        if entrada.get("apagado"):
            continue
        for variable, nombre in _puesto(papel, entrada["rank"]).files.items():
            ruta = _hallar(nombre, index)
            if ruta is None:
                raise ValueError(f"Faltan archivos de {papel}: {nombre}")
            found[variable] = ruta
    return found


def envs_de_perfil(perfil: dict, role: dict[str, Path], llama_bin: Path, root: Path) -> dict[str, dict[str, str]]:
    """Las variables de los dos motores para este perfil. `role` es variable → ruta (`role_paths_from`)."""
    codigo = (perfil.get("papeles") or {}).get("codigo")
    # Mellum: los hilos del perfil son el «cores» del reparto (ver `machine_profile_from`).
    cores = codigo["perillas"]["hilos"] if codigo else (os.cpu_count() or 4)
    texto = {key: str(path) for key, path in role.items()}
    apagados = frozenset(
        APAGADO_VARIABLE[papel]
        for papel, entrada in (perfil.get("papeles") or {}).items()
        if entrada.get("apagado") and papel in APAGADO_VARIABLE
    )
    return _envs(texto, llama_bin, cores=cores, root=root, profile=machine_profile_from(perfil), apagados=apagados)


def _motor_bin() -> Path:
    carpeta = os.environ.get("DAIMON_O_MOTOR_DIR")
    return (Path(carpeta) if carpeta else models_root() / "motor") / "bin" / "llama-server"


def _envs_del_perfil_en_disco(perfil: dict) -> dict[str, dict[str, str]]:
    root = models_root()
    return envs_de_perfil(perfil, role_paths_from(perfil, gguf_index(root)), _motor_bin(), root)


def _tiene_marca(path: Path) -> bool:
    primera = path.read_text(encoding="utf-8", errors="replace").splitlines()[:1]
    return primera == [MARCA]


def _escribir_atomico(target: Path, texto: str) -> None:
    """Un temporal con nombre único junto al archivo, `fsync` y `rename`: el vigía también escribe."""
    fd, temporal = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(texto)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporal, 0o644)
        swap(temporal, target)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temporal)
        raise


def _escribir(
    envs: dict[str, dict[str, str]], config_dir: Path, *, pisar_sin_marca: bool
) -> dict[str, Literal["escrito", "sin-marca"]]:
    config_dir.mkdir(parents=True, exist_ok=True)
    estado: dict[str, Literal["escrito", "sin-marca"]] = {}
    for name, values in envs.items():
        target = config_dir / name
        if target.exists() and not pisar_sin_marca and not _tiene_marca(target):
            estado[name] = "sin-marca"
            continue
        lines = [MARCA] + [f"{key}={shlex.quote(value)}" for key, value in values.items()]
        _escribir_atomico(target, "\n".join(lines) + "\n")
        estado[name] = "escrito"
    return estado


def escribir_perfil(perfil: dict, config_dir: Path) -> dict[str, Literal["escrito", "sin-marca"]]:
    """Escribe las variables del perfil con la marca del traje. Un archivo sin la marca (lo afinó
    alguien a mano) no se toca: para pisarlo está `adoptar`, que guarda una copia antes."""
    return _escribir(_envs_del_perfil_en_disco(perfil), config_dir, pisar_sin_marca=False)


def _libre(path: Path) -> Path:
    candidato, n = path, 1
    while candidato.exists():
        n += 1
        candidato = path.with_name(f"{path.name}.{n}")
    return candidato


def adoptar(config_dir: Path) -> dict[str, Literal["escrito", "sin-marca"]]:
    """Toma los archivos sin marca: copia cada uno a `<nombre>.antes-del-traje` y escribe con marca."""
    perfil = json.loads((config_dir / PERFIL).read_text(encoding="utf-8"))
    envs = _envs_del_perfil_en_disco(perfil)
    for name in envs:
        target = config_dir / name
        if target.exists() and not _tiene_marca(target):
            shutil.copy2(target, _libre(config_dir / (name + ".antes-del-traje")))
    return _escribir(envs, config_dir, pisar_sin_marca=True)


def write_envs(envs: dict[str, dict[str, str]], config_dir: Path) -> dict[str, bool]:
    """Escribe cada archivo de variables si no existe. Devuelve cuáles escribió: uno que ya está
    es de quien lo afinó para su máquina y no se toca."""
    config_dir.mkdir(parents=True, exist_ok=True)
    written: dict[str, bool] = {}
    for name, values in envs.items():
        target = config_dir / name
        if target.exists():
            written[name] = False
            continue
        lines = ["# Escrito por scripts/daimon-o instalar. Se puede editar: no se vuelve a pisar."]
        # Entre comillas si hace falta: una carpeta con espacios partiría la línea al leerla bash.
        lines += [f"{key}={shlex.quote(value)}" for key, value in values.items()]
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")
        written[name] = True
    return written


def _cpu_only(hardware: HardwareProfile, *, installed: bool) -> str | None:
    """Por qué Daimon-O NO puede correr sólo con el procesador en `hardware`; `None` si puede."""
    model = _model()
    if not installed and hardware.free_disk_gb < model.disk_gb + DISK_MARGIN_GB:
        return f"Falta disco: pide {model.disk_gb:g} GB y hay {hardware.free_disk_gb:g} GB libres."
    if hardware.ram_gb < model.ram_gb:
        return f"Pide {model.ram_gb:g} GB de RAM y hay {hardware.ram_gb:g}."
    return None


def _evaluate(*, cpu_only: bool = False) -> int:
    hardware = probe()
    report = catalog_report(hardware, models_root())
    row = next(item for item in report["models"] if item["id"] == MODEL_ID)
    blocked = _cpu_only(hardware, installed=bool(row.get("installed")))
    can = f"puede correr sólo con el procesador ({physical_cores()} núcleos, {hardware.ram_gb:g} GB de RAM): más lento que con placa."
    if cpu_only:
        print(f"Daimon-O: {'no entra — ' + blocked if blocked else can}")
        return 1 if blocked else 0
    print(f"Daimon-O: {row['fit']} — {row['reason']}")
    if row["fit"] != "no entra":
        return 0
    if blocked is None:
        print(f"Sin una placa así, {can}")
        return EXIT_CPU_ONLY
    fallback = report.get("recommended")
    if fallback and fallback != MODEL_ID:
        print(f"En este equipo conviene «{fallback}» (se baja desde la app de Daimon).")
    return 1


def _download(model_id: str = MODEL_ID, poll: float = 1.0) -> int:
    model = catalog_model(model_id)
    if model is None:
        print(f"ERROR: el catálogo no tiene «{model_id}»")
        return EXIT_UNKNOWN_MODEL
    if len(locate(model, models_root())) == len(model.files):
        print(f"Los archivos de {model.name} ya están en la máquina: no se baja nada.")
        return 0
    try:
        status = model_download.start_download(model_id)
    except model_download.DiskFullError as exc:
        print(f"ERROR: {exc}")
        return EXIT_NO_DISK
    except ValueError as exc:
        # Lo demás es origen no verificado u otro rechazo: no es disco.
        print(f"ERROR: {exc}")
        return EXIT_DOWNLOAD_FAILED
    last = -1
    while status.status == "running":
        percent = int(100 * status.done_bytes / status.total_bytes) if status.total_bytes else 0
        if percent != last:
            print(f"  {percent:3d} %  {status.current_file}", flush=True)
            last = percent
        time.sleep(poll)
    if status.status != "complete":
        print(f"ERROR: {status.error or 'la descarga no terminó'}")
        print("Volvé a correr el instalador: sigue desde donde quedó.")
        return EXIT_DOWNLOAD_FAILED
    print("  100 %  todo bajado y verificado")
    return 0


def _write(llama_bin: Path, config_dir: Path, *, cpu_only: bool = False) -> int:
    root = models_root()
    cores, profile = os.cpu_count() or 4, REFERENCE
    if cpu_only:
        cores = physical_cores()
        profile = cpu_profile(cores)
    try:
        envs = engine_envs(locate(_model(), root), llama_bin, cores=cores, root=root, profile=profile)
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1
    for name, fresh in write_envs(envs, config_dir).items():
        print(f"  {config_dir / name}: {'escrito' if fresh else 'ya existía, no se tocó'}")
    stale = [config_dir / name for name in envs if cpu_only and _uses_gpu(config_dir / name)]
    if stale:
        # Un archivo que ya estaba no se pisa; si era de una instalación con placa, la sigue pidiendo.
        print("AVISO: quedó la configuración de una instalación con placa, y sin placa no arranca.")
        print("  Borrá estos archivos y volvé a correr el instalador:")
        for path in stale:
            print(f"    {path}")
        return 1
    return 0


def _uses_gpu(env_file: Path) -> bool:
    """Si ese archivo de variables manda capas a la placa."""
    for line in env_file.read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("=")
        if key in {"DAIMON_CHARLA_GPU_LAYERS", "DAIMON_GPU_LAYERS"} and value.strip("'\"") not in {"", "0"}:
            return True
    return False


def _traje(args: argparse.Namespace) -> int:
    try:
        if args.command == "adoptar":
            estado = adoptar(args.config)
        else:
            perfil = json.loads(args.perfil.read_text(encoding="utf-8"))
            if args.simular:
                print(json.dumps(_envs_del_perfil_en_disco(perfil), ensure_ascii=False, indent=2))
                return 0
            estado = escribir_perfil(perfil, args.config)
    except (OSError, ValueError, KeyError) as exc:
        print(f"ERROR: {exc}")
        return 1
    for name, resultado in estado.items():
        destino = args.config / name
        print(f"  {destino}: {'escrito con la marca del traje' if resultado == 'escrito' else 'sin marca: no se tocó'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="daimon_o", description="Arma Daimon-O en esta máquina.")
    sub = parser.add_subparsers(dest="command", required=True)
    evaluate = sub.add_parser("evaluar", help="dice si Daimon-O entra en este equipo")
    evaluate.add_argument("--sin-placa", action="store_true", help="evalúa correrlo sólo con el procesador")
    download = sub.add_parser("bajar", help="baja y verifica los archivos que falten")
    download.add_argument("model_id", nargs="?", default=MODEL_ID, help="el modelo del catálogo (por defecto Daimon-O)")
    sub.add_parser("escalera", help="las escaleras de modelos por papel, en JSON")
    write = sub.add_parser("configurar", help="escribe las variables de los dos motores")
    write.add_argument("--bin", required=True, type=Path, help="el llama-server a usar")
    write.add_argument("--config-dir", required=True, type=Path)
    write.add_argument("--sin-placa", action="store_true", help="escribe el perfil de sólo procesador")
    traje = sub.add_parser("escribir-perfil", help="escribe las variables del perfil del traje")
    traje.add_argument("perfil", type=Path, help="el perfil-maquina.json de la calibración")
    traje.add_argument("--config", required=True, type=Path)
    traje.add_argument("--simular", action="store_true", help="imprime las variables sin escribir nada")
    take = sub.add_parser("adoptar", help="toma los archivos sin marca: copia y escribe con la marca del traje")
    take.add_argument("--config", required=True, type=Path)
    args = parser.parse_args(argv)
    if args.command in {"escribir-perfil", "adoptar"}:
        return _traje(args)
    if args.command == "evaluar":
        return _evaluate(cpu_only=args.sin_placa)
    if args.command == "bajar":
        return _download(args.model_id)
    if args.command == "escalera":
        print(json.dumps(escalera_report(models_root()), ensure_ascii=False, indent=2))
        return 0
    return _write(args.bin, args.config_dir, cpu_only=args.sin_placa)


if __name__ == "__main__":
    sys.exit(main())
