"""Contrato de los instaladores y lanzadores de Windows.

`scripts/install-llama.ps1` y `scripts/install-whisper.ps1` tienen que dejar los
binarios EXACTAMENTE donde los buscan `scripts/daimon.ps1` y
`scripts/start-llm.ps1`. Si la ruta se cambia en un solo lado, el orquestador
dice "falta llama-server" con el binario instalado: por eso la ruta no se
hardcodea aca, se lee del script que la consume.

No toca la red, y casi todo es estatico; lo que corre un guion se saltea sin PowerShell.
Tambien cubre que los .ps1 viejos deleguen en el orquestador en vez de mantener
su propia lista de procesos, y que daimon-doctor.ps1 mande la auth.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"

LLAMA = SCRIPTS / "install-llama.ps1"
WHISPER = SCRIPTS / "install-whisper.ps1"
DAIMON = SCRIPTS / "daimon.ps1"
START_LLM = SCRIPTS / "start-llm.ps1"
STOP = SCRIPTS / "stop-daimon-prod.ps1"
START = SCRIPTS / "start-daimon-prod.ps1"
DOCTOR = SCRIPTS / "daimon-doctor.ps1"
INSTALL_PROD = SCRIPTS / "install-daimon-prod.ps1"
INSTALL_STARTUP = SCRIPTS / "install-daimon-startup.ps1"

INSTALADORES = (LLAMA, WHISPER)

PWSH = shutil.which("pwsh")


def _texto(ruta: Path) -> str:
    return ruta.read_text(encoding="utf-8")


def _literales_con(texto: str, fragmento: str) -> set[str]:
    """Literales entre comillas dobles que contienen `fragmento`.

    Alcanza para Join-Path: la ruta relativa de Windows se escribe como un
    literal, sin concatenaciones.
    """
    return set(re.findall(r'"([^"\r\n]*' + re.escape(fragmento) + r'[^"\r\n]*)"', texto))


def _directorio_de_llama() -> str:
    """Directorio de llama-server.exe, leido del orquestador y de start-llm.ps1."""
    directorios: set[str] = set()
    for ruta in (DAIMON, START_LLM):
        for literal in _literales_con(_texto(ruta), ".local/src/llama.cpp/build/bin"):
            if literal.lower().endswith("llama-server.exe"):
                directorios.add(literal[: -len("llama-server.exe")].rstrip("/"))
    assert directorios, (
        "ni daimon.ps1 ni start-llm.ps1 nombran "
        '".local/src/llama.cpp/build/bin/llama-server.exe"'
    )
    assert len(directorios) == 1, (
        f"daimon.ps1 y start-llm.ps1 buscan llama-server en rutas distintas: {sorted(directorios)}"
    )
    return directorios.pop()


def _rutas_de_whisper() -> tuple[str, str]:
    """(ruta de whisper-server.exe, ruta del modelo base) segun daimon.ps1."""
    texto = _texto(DAIMON)
    ejecutables = {
        literal
        for literal in _literales_con(texto, "whisper-server.exe")
        if literal.lower().endswith("whisper-server.exe")
    }
    modelos = {
        literal for literal in _literales_con(texto, "ggml-base.bin") if literal.endswith("ggml-base.bin")
    }
    assert len(ejecutables) == 1, f"daimon.ps1 no tiene una unica ruta de whisper-server: {ejecutables}"
    assert len(modelos) == 1, f"daimon.ps1 no tiene una unica ruta de ggml-base.bin: {modelos}"
    return ejecutables.pop(), modelos.pop()


def test_los_instaladores_existen() -> None:
    for ruta in INSTALADORES:
        assert ruta.is_file(), f"falta {ruta.relative_to(ROOT)}"
        assert ruta.stat().st_size > 0


@pytest.mark.parametrize("ruta", INSTALADORES, ids=lambda p: p.name)
def test_solo_hablan_con_los_hosts_permitidos(ruta: Path) -> None:
    texto = _texto(ruta)
    permitidos = {"api.github.com", "github.com", "huggingface.co"}
    hosts = set(re.findall(r"https?://([^/\"'\s:]+)", texto))
    no_permitidos = sorted(hosts - permitidos)
    assert not no_permitidos, (
        f"{ruta.name} habla con hosts fuera del contrato: {no_permitidos} "
        f"(permitidos: {sorted(permitidos)})"
    )
    assert hosts, f"{ruta.name} no declara ninguna URL"


@pytest.mark.parametrize("ruta", INSTALADORES, ids=lambda p: p.name)
def test_sin_invoke_expression(ruta: Path) -> None:
    texto = _texto(ruta)
    # `iex` es el alias corto de Invoke-Expression: ninguno de los dos baja y
    # ejecuta texto remoto.
    assert not re.search(r"\b(?:Invoke-Expression|iex)\b", texto, re.IGNORECASE), (
        f"{ruta.name} usa Invoke-Expression/iex"
    )


@pytest.mark.parametrize("ruta", INSTALADORES, ids=lambda p: p.name)
def test_falla_ruidoso_y_es_idempotente(ruta: Path) -> None:
    texto = _texto(ruta)
    assert re.search(r'\$ErrorActionPreference\s*=\s*"Stop"', texto), (
        f"{ruta.name} tiene que cortar en el primer error"
    )
    assert re.search(r'\[string\]\$Tag\s*=\s*"latest"', texto), (
        f"{ruta.name} debe exponer -Tag con default latest"
    )
    assert re.search(r"\[switch\]\$Force", texto), f"{ruta.name} debe permitir -Force"
    assert "nvidia-smi" in texto, f"{ruta.name} debe detectar la GPU con nvidia-smi"
    assert "cuda" in texto.lower() and "cpu" in texto.lower(), (
        f"{ruta.name} debe elegir variante CUDA o CPU"
    )


def test_llama_server_queda_donde_lo_espera_el_orquestador() -> None:
    destino = _directorio_de_llama()
    instalador = _texto(LLAMA)

    assert f'"{destino}"' in instalador, (
        f"install-llama.ps1 no instala en {destino!r}, que es el directorio que "
        "leen scripts/daimon.ps1 y scripts/start-llm.ps1"
    )
    assert "llama-server.exe" in instalador
    # El zip CUDA necesita su cudart: sin el, el binario no arranca.
    assert re.search(r"cudart-llama-bin-win-cuda-", instalador), (
        "install-llama.ps1 no baja el cudart del mismo release para la variante CUDA"
    )


def test_whisper_queda_donde_lo_espera_el_orquestador() -> None:
    ejecutable, modelo = _rutas_de_whisper()
    instalador = _texto(WHISPER)

    directorio_exe = ejecutable.rsplit("/", 1)[0]
    nombre_modelo = modelo.rsplit("/", 1)[-1]
    directorio_modelo = modelo.rsplit("/", 1)[0]

    assert f'"{directorio_exe}"' in instalador, (
        f"install-whisper.ps1 no instala en {directorio_exe!r}, que es la ruta que "
        "lee scripts/daimon.ps1"
    )
    assert f'"{directorio_modelo}"' in instalador and f'"{nombre_modelo}"' in instalador, (
        f"install-whisper.ps1 no deja el modelo en {directorio_modelo}/{nombre_modelo}"
    )
    assert re.search(r"huggingface\.co/[A-Za-z0-9_.-]+/whisper\.cpp", instalador), (
        "el modelo tiene que venir del repo oficial de Hugging Face"
    )


def test_daimon_ps1_y_start_llm_ps1_coinciden_en_la_ruta_de_llama() -> None:
    # Si cambian la ruta en el orquestador pero no en start-llm.ps1 (o al
    # contrario), el instalador no puede satisfacer a los dos: el test lo dice.
    assert _directorio_de_llama()


def test_stop_daimon_prod_delega_en_el_orquestador() -> None:
    texto = _texto(STOP)
    assert '"daimon.ps1"' in texto or "'daimon.ps1'" in texto, (
        "stop-daimon-prod.ps1 no apunta a scripts/daimon.ps1"
    )
    assert re.search(r'-File\s+\$\w+\s+"down"', texto), (
        "stop-daimon-prod.ps1 tiene que invocar daimon.ps1 con el subcomando down"
    )
    # La lista propia de PIDs era la copia que se desincronizaba del stack real.
    assert "*.pid" not in texto and ".daimon-runtime/prod" not in texto, (
        "stop-daimon-prod.ps1 conserva la lista de PIDs vieja en vez de delegar"
    )


@pytest.mark.parametrize("ruta", (INSTALL_PROD, INSTALL_STARTUP), ids=lambda p: p.name)
def test_los_instaladores_viejos_arrancan_con_el_orquestador(ruta: Path) -> None:
    texto = _texto(ruta)
    assert '"daimon.ps1"' in texto, f"{ruta.name} no referencia scripts/daimon.ps1"
    assert re.search(r'\bup\b', texto), f"{ruta.name} no arranca con el subcomando up"
    assert "start-daimon-prod.ps1" not in texto, (
        f"{ruta.name} sigue apuntando al arranque de julio"
    )


def test_start_daimon_prod_es_un_shim_del_orquestador() -> None:
    texto = _texto(START)
    assert '"daimon.ps1"' in texto, "start-daimon-prod.ps1 no apunta a scripts/daimon.ps1"
    assert re.search(r'-File\s+\$daimonScript\s+"up"', texto), (
        "start-daimon-prod.ps1 tiene que relanzar daimon.ps1 con el subcomando up"
    )
    assert "DAIMON_SERVICES" in texto, (
        "start-daimon-prod.ps1 no traduce sus switches -Skip* al selector compartido"
    )
    for switch in ("SkipLlm", "SkipVision", "SkipHost", "SkipVoice", "SkipStt", "SkipShell"):
        assert switch in texto, f"el shim perdió el switch legacy -{switch}"
    codigo = "\n".join(
        linea for linea in texto.splitlines() if not linea.lstrip().startswith("#")
    )
    assert "Start-ManagedProcess" not in codigo, (
        "start-daimon-prod.ps1 volvió a gestionar procesos por su cuenta"
    )
    assert ".daimon-runtime/prod" not in codigo, (
        "start-daimon-prod.ps1 conserva la lista de PIDs vieja en vez de delegar"
    )


@pytest.mark.parametrize("ruta", INSTALADORES, ids=lambda p: p.name)
def test_verifica_el_sha256_publicado_por_el_release(ruta: Path) -> None:
    # Sin comprobar el digest, un ZIP corrupto o manipulado se descomprime y
    # arranca: el fallo aparece como "llama-server no imprime version".
    texto = _texto(ruta)
    assert "Get-AssetSha256" in texto, f"{ruta.name} no lee el digest del asset"
    assert "$Asset.digest" in texto, f"{ruta.name} ignora el digest que publica la API"
    assert "Get-FileHash -Algorithm SHA256" in texto, f"{ruta.name} no calcula el sha256 local"


def test_whisper_verifica_el_modelo_contra_huggingface() -> None:
    texto = _texto(WHISPER)
    assert "Get-ModelSha256" in texto, "install-whisper.ps1 no consulta el sha256 del modelo"
    assert "lfs" in texto and "oid" in texto, (
        "la verificación tiene que usar el lfs.oid que publica la API de Hugging Face"
    )
    assert re.search(r"api/models/[A-Za-z0-9_.-]+/whisper\.cpp/tree/main", texto), (
        "la consulta del sha256 no apunta al repo oficial de whisper.cpp"
    )


def test_doctor_manda_auth_y_lee_los_servicios_del_orquestador() -> None:
    texto = _texto(DOCTOR)
    assert "X-Daimon-Key" in texto, (
        "daimon-doctor.ps1 no manda X-Daimon-Key: con la key configurada reporta "
        "401 como si el stack estuviera roto (CONTRIBUTING seccion 0)"
    )
    assert "DAIMON_API_KEY" in texto
    assert re.search(r'-File\s+\$scriptPath\s+"status"', texto), (
        "daimon-doctor.ps1 tiene que leer servicios y puertos de daimon.ps1 status"
    )
    # Una tabla de puertos propia es la copia que se desincroniza.
    assert "SERVICE_PORTS" not in texto and "Get-NetTCPConnection" not in texto, (
        "daimon-doctor.ps1 duplica la tabla de puertos del orquestador"
    )


@pytest.mark.parametrize(
    "ruta", (LLAMA, WHISPER, STOP, DAIMON, DOCTOR, INSTALL_PROD, INSTALL_STARTUP, START), ids=lambda p: p.name
)
def test_sin_sintaxis_exclusiva_de_powershell_7(ruta: Path) -> None:
    # Los .ps1 tienen que correr en Windows PowerShell 5.1, donde `??` y `?.`
    # no existen. Los comentarios pueden nombrarlos; el codigo no.
    codigo = "\n".join(
        linea
        for linea in _texto(ruta).splitlines()
        if not linea.lstrip().startswith("#")
    )
    assert "??" not in codigo, f"{ruta.name}: el operador ?? no existe en PowerShell 5.1"
    assert not re.search(r"\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\?\.", codigo), (
        f"{ruta.name}: el operador ?. no existe en PowerShell 5.1"
    )


def test_el_instalador_del_motor_acepta_lo_que_le_pide_la_app() -> None:
    """Un parametro que el script no tiene corta la bajada con un error de PowerShell."""
    pedido = (ROOT / "services/host/daimon_host/usar_modelo.py").read_text(encoding="utf-8")
    llamada = re.search(r"powershell\(.*?\)\n", pedido, re.S)
    assert llamada, "no encontre donde la app corre install-llama.ps1"
    opciones = set(re.findall(r'"-(\w+)"', llamada.group(0)))
    parametros = set(re.findall(r"\$(\w+)", _texto(LLAMA).split("\nparam(", 1)[1].split("\n)", 1)[0]))
    assert opciones == {"Tag", "Destination"} and opciones <= parametros


@pytest.mark.skipif(PWSH is None, reason="sin PowerShell")
@pytest.mark.parametrize("placa", (False, True), ids=("sin placa", "con placa"))
def test_el_motor_de_la_app_se_baja_directo_y_con_su_huella(tmp_path: Path, placa: bool) -> None:
    """La API de GitHub contesta 60 preguntas por hora a cada conexion: en una compartida no habia modelo local."""
    pedido = (ROOT / "services/host/daimon_host/usar_modelo.py").read_text(encoding="utf-8")
    version = re.search(r'^ENGINE_TAG = "(\w+)"', pedido, re.M)
    assert version
    tag = version.group(1)
    if placa:
        smi = tmp_path / "nvidia-smi"
        smi.write_text("#!/bin/sh\necho 'GPU 0: de mentira'\n", encoding="utf-8")
        smi.chmod(0o755)
    falsos = (
        "function Invoke-RestMethod { throw 'le pregunto a la API' }; "
        "function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing, $TimeoutSec) "
        "Write-Host \"BAJA $Uri\"; Set-Content -Path $OutFile -Value 'otra cosa' }; "
    )
    assert PWSH
    salida = subprocess.run(
        [PWSH, "-NoProfile", "-Command", f"{falsos} & '{LLAMA}' -Tag {tag} -Destination '{tmp_path / 'motor'}'"],
        capture_output=True, text=True, check=False, env={**os.environ, "PATH": f"{tmp_path}:/usr/bin-no"},
    ).stdout  # fmt: skip
    paquete = f"llama-{tag}-bin-win-cuda-12.4-x64.zip" if placa else f"llama-{tag}-bin-win-cpu-x64.zip"
    bajo = re.findall(r"^BAJA (\S+)$", salida, re.M)
    assert bajo == [f"https://github.com/ggml-org/llama.cpp/releases/download/{tag}/{paquete}"], salida
    assert f"sha256 no coincide para {paquete}" in salida and not (tmp_path / "motor").exists()


SIN_BUSCAR = '$PSModuleAutoLoadingPreference = "None"'
#: Los comandos que sólo existen en Windows, y el módulo que los trae.
SOLO_WINDOWS = {"Get-NetTCPConnection": "NetTCPIP", "Get-CimInstance": "CimCmdlets"}
_COMANDOS = """
$arbol = [System.Management.Automation.Language.Parser]::ParseFile('{guion}', [ref]$null, [ref]$null)
$tipo = [System.Management.Automation.Language.FunctionDefinitionAst]
$propias = $arbol.FindAll({{ $args[0] -is $tipo }}, $true).Name
$tipo = [System.Management.Automation.Language.CommandAst]
$usa = @{{}}
foreach ($nombre in ($arbol.FindAll({{ $args[0] -is $tipo }}, $true) | ForEach-Object {{ $_.GetCommandName() }})) {{
    if ($nombre -and $nombre -notin $propias) {{ $usa[$nombre] = [string](Get-Command $nombre -ErrorAction Ignore).ModuleName }}
}}
$usa | ConvertTo-Json
"""


@pytest.mark.skipif(PWSH is None, reason="sin PowerShell")
@pytest.mark.parametrize("guion", (DAIMON, LLAMA, SCRIPTS / "paquete/windows/apagar.ps1"), ids=lambda ruta: ruta.name)
def test_los_guiones_de_la_app_cargan_los_modulos_que_usan_y_no_buscan_en_los_demas(guion: Path) -> None:
    """Buscar un `nvidia-smi` que no esta los abria todos: 20 segundos en cada arranque de Daimon."""
    texto = _texto(guion)
    assert SIN_BUSCAR in texto
    cargados = re.search(r"^Import-Module ([\w., ]+?)(?: -ErrorAction \w+)?$", texto.split(SIN_BUSCAR)[0], re.M)
    assert cargados, "sin buscarlos, los que usa los tiene que cargar antes"
    modulos = {"Microsoft.PowerShell.Core", *cargados.group(1).split(", ")}
    assert PWSH
    salida = subprocess.run(
        [PWSH, "-NoProfile", "-Command", _COMANDOS.format(guion=guion)], capture_output=True, text=True, check=True
    ).stdout
    usa = {nombre: modulo for nombre, modulo in json.loads(salida).items() if re.fullmatch(r"[A-Z]\w+-\w+", nombre)}
    assert "Join-Path" in usa
    faltan = {nombre for nombre, modulo in usa.items() if (modulo or SOLO_WINDOWS.get(nombre)) not in modulos}
    assert not faltan, f"{guion.name} usa {sorted(faltan)} y no carga su modulo"


@pytest.mark.parametrize("guion", sorted(SCRIPTS.rglob("*.ps1")), ids=lambda ruta: ruta.name)
def test_un_guion_con_tildes_lleva_la_marca_que_windows_necesita(guion: Path) -> None:
    """Sin ella la PowerShell que trae Windows lee cada tilde como dos signos, y una raya entre comillas corta el texto."""
    crudo = guion.read_bytes()
    assert crudo.isascii() or crudo.startswith(b"\xef\xbb\xbf")
