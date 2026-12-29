"""Paridad entre `scripts/daimon` (bash) y `scripts/daimon.ps1` (Windows).

Regla del repo: "toda copia diverge". El lanzador de Windows existe para que un
clon en Windows 11 levante el MISMO stack que el de Linux, así que la copia no
puede quedar a mano: este test lee los dos archivos y exige el mismo conjunto de
servicios, el mismo puerto por defecto, la misma variable de entorno de puerto y
los mismos subcomandos. También exige que `start-llm.ps1` pase cada flag que
`start-llm.sh` le pasa a llama-server.

No ejecuta PowerShell: es estático y por eso corre en cualquier CI. Un cambio de
puerto en uno solo de los dos lados rompe `status` (dice "caído" con el servicio
vivo) y hace que `up` arranque un segundo proceso que muere contra el primero;
por eso el test falla.
"""

from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
BASH = ROOT / "scripts" / "daimon"
PS1 = ROOT / "scripts" / "daimon.ps1"
LLM_SH = ROOT / "scripts" / "start-llm.sh"
LLM_PS1 = ROOT / "scripts" / "start-llm.ps1"


def _bash_port_table() -> dict[str, tuple[str, int]]:
    """`servicio -> (variable de entorno o "", puerto por defecto)`.

    Sale de port_of(): las formas que usa el bash son `echo N`,
    `env_port VAR N`, `echo "${VAR:-N}"` y `scoped_port VAR N` (entorno del
    proceso, después .env, después default).
    """
    texto = BASH.read_text(encoding="utf-8")
    cuerpo = texto.split("port_of() {", 1)[1].split("\n}\n", 1)[0]
    tabla: dict[str, tuple[str, int]] = {}
    for linea in cuerpo.splitlines():
        caso = re.match(r"\s*([a-z]+)\)\s*(.+?);;\s*$", linea)
        if not caso:
            continue
        servicio, expresion = caso.group(1), caso.group(2).strip()

        fijo = re.fullmatch(r"echo\s+(\d+)", expresion)
        con_env = re.fullmatch(r"env_port\s+([A-Z0-9_]+)\s+(\d+)", expresion)
        con_default = re.fullmatch(r'echo\s+"\$\{([A-Z0-9_]+):-(\d+)\}"', expresion)
        con_scoped = re.fullmatch(r"scoped_port\s+([A-Z0-9_]+)\s+(\d+)", expresion)
        if fijo:
            tabla[servicio] = ("", int(fijo.group(1)))
        elif con_env:
            tabla[servicio] = (con_env.group(1), int(con_env.group(2)))
        elif con_default:
            tabla[servicio] = (con_default.group(1), int(con_default.group(2)))
        elif con_scoped:
            tabla[servicio] = (con_scoped.group(1), int(con_scoped.group(2)))
        else:  # una forma nueva que este test no entiende: mejor fallar que adivinar
            raise AssertionError(f"port_of() tiene una forma de puerto no reconocida: {expresion!r}")
    return tabla


def _ps1_port_table() -> dict[str, tuple[str, int]]:
    """La $SERVICE_PORTS de daimon.ps1, que es la que usa Get-PortOf."""
    texto = PS1.read_text(encoding="utf-8")
    tabla: dict[str, tuple[str, int]] = {}
    patron = re.compile(
        r'@\{\s*Name\s*=\s*"([a-z]+)"\s*;\s*Port\s*=\s*(\d+)\s*;\s*Env\s*=\s*"([A-Z0-9_]*)"\s*\}'
    )
    for servicio, puerto, variable in patron.findall(texto):
        tabla[servicio] = (variable, int(puerto))
    return tabla


def _bash_service_lists() -> list[tuple[str, ...]]:
    """Las dos listas SERVICES= del bash: base y con el equipo local."""
    texto = BASH.read_text(encoding="utf-8")
    # Sólo las listas literales: después el bash reasigna SERVICES con
    # `("${con_embed[@]}")`, que no es una lista de nombres.
    bloques = re.findall(r"^[ \t]*SERVICES=\(([a-z ]*)\)$", texto, re.M)
    assert len(bloques) == 2, "el bash debe declarar SERVICES base y SERVICES con helper"
    return [tuple(bloque.split()) for bloque in bloques]


def _ps1_array(nombre: str) -> tuple[str, ...]:
    texto = PS1.read_text(encoding="utf-8")
    bloque = re.search(r"\$" + re.escape(nombre) + r"\s*=\s*@\(([^)]*)\)", texto)
    assert bloque, f"falta ${nombre} en daimon.ps1"
    return tuple(re.findall(r'"([a-z]+)"', bloque.group(1)))


def _bash_commands() -> set[str]:
    texto = BASH.read_text(encoding="utf-8")
    despacho = texto.split('case "${1:-up}" in', 1)[1]
    return set(re.findall(r"^\s{2}([a-z][a-z-]*)\)", despacho, re.M))


def _ps1_commands() -> set[str]:
    texto = PS1.read_text(encoding="utf-8")
    despacho = texto.split("switch ($cmd) {", 1)[1]
    return set(re.findall(r'^\s+"([a-z][a-z-]*)"\s*\{', despacho, re.M))


def _flags_de_llama_server(texto: str) -> set[str]:
    """Flags largos que el script le pasa a llama-server (ignora comentarios)."""
    flags: set[str] = set()
    for linea in texto.splitlines():
        if linea.lstrip().startswith("#"):
            continue
        flags.update(re.findall(r"--[a-z][a-z0-9-]*", linea))
    return flags


def test_mismo_conjunto_de_servicios() -> None:
    base, equipo = _bash_service_lists()

    assert _ps1_array("BASE_SERVICES") == base, (
        "daimon.ps1 y scripts/daimon deben listar los mismos servicios base, en el mismo orden"
    )
    assert _ps1_array("TEAM_SERVICES") == equipo, (
        "con DAIMON_LOCAL_TEAM=1 los dos lanzadores deben arrancar los mismos servicios"
    )
    # El embedder se inyecta antes de rag en los dos (no está en las listas base).
    assert "embed" not in base and "embed" not in equipo
    texto = PS1.read_text(encoding="utf-8")
    assert re.search(r'\$EMBED_SERVICE\s*=\s*"embed"', texto)
    # No basta con que exista la constante: Get-Services tiene que insertarlo
    # ANTES de rag, o MonkeyGrab arranca sin embedder.
    cuerpo = texto.split("function Get-Services {", 1)[1].split("\n}\n", 1)[0]
    assert '$lista += $EMBED_SERVICE' in cuerpo and '$lista += $svc' in cuerpo
    assert cuerpo.index('$lista += $EMBED_SERVICE') < cuerpo.index('$lista += $svc')


def test_mismo_puerto_y_misma_variable_por_servicio() -> None:
    bash = _bash_port_table()
    ps1 = _ps1_port_table()

    assert ps1, "no se pudo leer $SERVICE_PORTS de daimon.ps1"
    assert set(ps1) == set(bash), (
        "los servicios con puerto no coinciden: "
        f"sólo en bash={sorted(set(bash) - set(ps1))}, sólo en ps1={sorted(set(ps1) - set(bash))}"
    )
    for servicio in sorted(bash):
        variable_bash, puerto_bash = bash[servicio]
        variable_ps1, puerto_ps1 = ps1[servicio]
        assert puerto_ps1 == puerto_bash, (
            f"{servicio}: el bash usa :{puerto_bash} y el .ps1 :{puerto_ps1}"
        )
        assert variable_ps1 == variable_bash, (
            f"{servicio}: el bash lee {variable_bash or 'un puerto fijo'} y el .ps1 "
            f"{variable_ps1 or 'un puerto fijo'}"
        )


def test_mismos_subcomandos() -> None:
    bash = _bash_commands()
    ps1 = _ps1_commands()

    assert bash, "no se pudieron leer los subcomandos del bash"
    assert ps1 == bash, (
        f"subcomandos distintos: sólo en bash={sorted(bash - ps1)}, sólo en ps1={sorted(ps1 - bash)}"
    )
    assert "up" in ps1 and "down" in ps1 and "status" in ps1
    assert "pids" in ps1 and "logs" in ps1 and "restart" in ps1 and "restart-one" in ps1


def test_start_llm_ps1_pasa_los_mismos_flags() -> None:
    bash = LLM_SH.read_text(encoding="utf-8")
    ps1 = LLM_PS1.read_text(encoding="utf-8")

    flags_bash = _flags_de_llama_server(bash)
    flags_ps1 = _flags_de_llama_server(ps1)

    # Los que importan de verdad para la receta; si el bash suma uno nuevo, el
    # .ps1 tiene que sumarlo también o Windows sirve un modelo distinto.
    receta = {"--model", "--parallel", "--kv-unified", "--slot-save-path"}
    assert receta <= flags_bash, "start-llm.sh dejó de usar la receta validada"
    # La plantilla va por el entorno: como argumento, PowerShell 5.1 le saca las comillas.
    assert "--chat-template-kwargs" not in flags_ps1 and "$env:LLAMA_ARG_CHAT_TEMPLATE_KWARGS" in ps1
    faltantes = sorted(flags_bash - flags_ps1 - {"--chat-template-kwargs"})
    assert not faltantes, f"start-llm.ps1 no pasa estos flags de start-llm.sh: {faltantes}"
    assert "-ctk" in ps1 and "-ctv" in ps1 and "-fa" in ps1, (
        "la caché q8_0 y flash-attention son parte de la receta"
    )
    # Los estados KV se sacaron el 5/11: el host ya no lee esa variable, y el .ps1 no la arma.
    assert not re.search(r"Env:DAIMON_NATIVE_STATES_DIR|GetEnvironmentVariable\(\"DAIMON_NATIVE_STATES_DIR", ps1)


def test_sin_sintaxis_exclusiva_de_powershell_7() -> None:
    # Los .ps1 nuevos tienen que correr en Windows PowerShell 5.1, donde `??`
    # y `?.` no existen. El parser de PowerShell 7 los aceptaría y el fallo sólo
    # aparecería en la máquina del usuario.
    for archivo in (PS1, LLM_PS1, ROOT / "scripts" / "start-embed.ps1", ROOT / "scripts" / "start-helper.ps1"):
        # Los comentarios pueden nombrar los operadores; lo que importa es el código.
        codigo = "\n".join(
            linea for linea in archivo.read_text(encoding="utf-8").splitlines()
            if not linea.lstrip().startswith("#")
        )
        assert "??" not in codigo, f"{archivo.name}: el operador ?? no existe en PowerShell 5.1"
        # `?.` como operador se ve en `$variable?.propiedad`; la regex de los
        # patrones de proceso contiene `(\.exe)?.*`, que no es sintaxis.
        assert not re.search(r"\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\?\.", codigo), (
            f"{archivo.name}: el operador ?. no existe en PowerShell 5.1"
        )


@pytest.mark.parametrize("nombre", ["daimon.ps1", "install-llama.ps1", "start-llm.ps1", "start-nucleo.ps1"])
def test_un_aviso_de_un_programa_no_corta_el_lanzador(nombre: str) -> None:
    """Con «Stop», PowerShell 5.1 corta a la primera línea que un programa escribe por la salida de errores, si está
    redirigida. Preparar los datos avisa por ahí: en Windows el host no arrancaba, y PowerShell 7 no lo muestra."""
    codigo = (ROOT / "scripts" / nombre).read_text(encoding="utf-8-sig")
    for funcion in re.split(r"(?m)^function ", codigo):
        if re.search(r"(?m)^[^#\n]*&\s+[$\w][^\n]*\s2>", funcion):
            assert '$ErrorActionPreference = "Continue"' in funcion, f"{nombre}: {funcion.splitlines()[0]}"


def test_puerto_manda_el_entorno_del_proceso_y_luego_el_env_file() -> None:
    # Un DAIMON_*_PORT exportado en la sesión tiene que mover el stack en los
    # dos lanzadores; si uno solo lee el .env, `up` arranca al lado de un stack
    # ya configurado y `status` marca caído lo que está vivo.
    bash = BASH.read_text(encoding="utf-8")
    cuerpo = bash.split("scoped_port() {", 1)[1].split("\n}\n", 1)[0]
    assert '"${!1:-}"' in cuerpo, "scoped_port() no mira el entorno del proceso"
    assert "env_port" in cuerpo, "scoped_port() no cae al .env"
    assert cuerpo.index('"${!1:-}"') < cuerpo.index("env_port"), (
        "el entorno del proceso tiene que ganarle al .env"
    )

    ps1 = PS1.read_text(encoding="utf-8")
    get_port = ps1.split("function Get-PortOf {", 1)[1].split("\n}\n", 1)[0]
    assert "[Environment]::GetEnvironmentVariable($entrada.Env)" in get_port
    assert "Get-EnvPort" in get_port
    assert get_port.index("GetEnvironmentVariable") < get_port.index("Get-EnvPort"), (
        "Get-PortOf tiene que mirar el entorno del proceso antes que el .env"
    )


def test_los_dos_lanzadores_filtran_con_daimon_services() -> None:
    # El shim de start-daimon-prod.ps1 traduce sus -Skip* a DAIMON_SERVICES:
    # el selector vive en los dos lanzadores y se documenta en el uso.
    bash = BASH.read_text(encoding="utf-8")
    ps1 = PS1.read_text(encoding="utf-8")
    for nombre, texto in (("scripts/daimon", bash), ("daimon.ps1", ps1)):
        assert "DAIMON_SERVICES" in texto, f"{nombre} no aplica el selector DAIMON_SERVICES"
        assert "DAIMON_SERVICES=a,b" in texto, f"{nombre} no documenta DAIMON_SERVICES en el uso"
    assert 'case ",${DAIMON_SERVICES},"' in bash, (
        "el bash no filtra SERVICES por DAIMON_SERVICES"
    )
    cuerpo = ps1.split("function Get-Services {", 1)[1].split("\n}\n", 1)[0]
    assert 'Get-ScopedEnv "DAIMON_SERVICES"' in cuerpo, (
        "Get-Services no filtra por DAIMON_SERVICES"
    )


def test_el_shell_preview_corre_en_apps_shell_en_los_dos() -> None:
    # `vite preview` sirve el dist del CWD: lanzado desde la raíz del repo
    # queda en 404 sin que el puerto deje de escuchar. El bash lo evita con
    # `pnpm --filter @daimon/shell preview`; el .ps1 tiene que fijar el cwd.
    ps1 = PS1.read_text(encoding="utf-8")
    assert 'Join-Path $repo "apps/shell"' in ps1, (
        "daimon.ps1 lanza el preview del shell fuera de apps/shell"
    )
    bash = BASH.read_text(encoding="utf-8")
    assert "pnpm --filter @daimon/shell preview" in bash, (
        "scripts/daimon dejó de lanzar el preview por el filtro del paquete"
    )


# Puertos que los frameworks de dev consideran suyos por defecto (Vite 5173,
# CRA/Next 3000, vite preview 4173, uvicorn 8000, Gradio 7860, Angular 4200...).
# El preview del shell vive detachado tras `up` y sobrevive al cierre del
# terminal: si ocupa uno de estos, cualquier otro proyecto de la máquina pierde
# su puerto en silencio (Vite se muda con un aviso que nadie lee) y la URL de
# siempre responde con la web de Daimon.
PUERTOS_DEFAULT_DE_FRAMEWORK = {3000, 3001, 3333, 4000, 4200, 5000, 5173, 5174, 7860, 8000, 8080, 8888}


def test_el_shell_no_ocupa_un_puerto_default_de_framework() -> None:
    for nombre, tabla in (("bash", _bash_port_table()), ("daimon.ps1", _ps1_port_table())):
        puerto = tabla["shell"][1]
        assert puerto not in PUERTOS_DEFAULT_DE_FRAMEWORK, (
            f"{nombre}: el shell del stack vuelve a ocupar el {puerto}, un puerto "
            "default de framework — el preview detachado le roba el puerto a "
            "cualquier otro proyecto"
        )


def test_los_dos_lanzadores_suman_la_vision_despues_del_modelo_con_el_mismo_interruptor() -> None:
    bash = BASH.read_text(encoding="utf-8")
    assert 'scoped_env DAIMON_LOCAL_NUCLEO 0)" == "1"' in bash
    assert '[ "$svc" = "llm" ] && con_nucleo+=(nucleo)' in bash
    texto = PS1.read_text(encoding="utf-8")
    assert re.search(r'\$NUCLEO_SERVICE\s*=\s*"nucleo"', texto)
    cuerpo = texto.split("function Get-Services {", 1)[1].split("\n}\n", 1)[0]
    assert '$svc -eq "llm" -and (Get-ScopedEnv "DAIMON_LOCAL_NUCLEO" "0") -eq "1"' in cuerpo
    assert cuerpo.index("$lista += $svc") < cuerpo.index("$lista += $NUCLEO_SERVICE")


def _lite_defaults(texto: str, patron: str) -> set[tuple[str, str]]:
    return set(re.findall(patron, texto))


def test_en_lite_los_dos_lanzadores_fijan_los_mismos_valores_por_defecto() -> None:
    """MinerU y el reranker van a CPU en `lite` en los dos: en GPU chica revientan con CUDA OOM.

    El test de bash corre el lanzador (`test_daimon_launcher.py`); acá se exige que Windows fije la
    misma lista, cada uno sólo si no viene explícito.
    """
    bash = BASH.read_text(encoding="utf-8").split('if [ "$perfil" = "lite" ]; then', 1)[1].split("\n        fi\n", 1)[0]
    ps1 = (
        PS1.read_text(encoding="utf-8")
        .split("# Perfil liviano: preset de MonkeyGrab", 1)[1]
        .split("\n                }\n", 1)[0]
    )
    en_bash = _lite_defaults(bash, r'\[ -z "\$\{(\w+):-\}" \] && export \1="([^"]+)"')
    en_ps1 = _lite_defaults(
        ps1,
        r'if \(-not \$vars\.ContainsKey\("(\w+)"\) -and -not \$env:\1\) \{\s*\$vars\["\1"\] = "([^"]+)"',
    )
    assert en_bash == en_ps1
    assert ("RERANKER_DEVICE", "cpu") in en_bash and ("MINERU_DEVICE_MODE", "cpu") in en_bash


def test_los_dos_lanzadores_dejan_pasar_las_mismas_claves_del_env_a_monkeygrab() -> None:
    """Bash deja pasar `RERANKER_*`; Windows tenía tres nombres a mano y una cuarta se perdía."""
    case = re.search(r"\n\s*(MONKEYGRAB_\*=\*\|[^)]+)\)\n", BASH.read_text(encoding="utf-8"))
    assert case, "no encontré el case de las claves de MonkeyGrab en scripts/daimon"
    patrones = case.group(1).split("|")
    bash_prefijos = {p.removesuffix("*=*") for p in patrones if p.endswith("*=*")}
    bash_claves = {p.removesuffix("=*") for p in patrones if not p.endswith("*=*")}

    ps1 = PS1.read_text(encoding="utf-8")
    prefijos = re.search(r"\$clave -match '\^\(([^)]+)\)'", ps1)
    claves = re.search(r'\$clave -in @\(([^)]+)\)', ps1)
    assert prefijos and claves, "no encontré el filtro de claves de MonkeyGrab en scripts/daimon.ps1"
    ps1_prefijos = set(prefijos.group(1).split("|"))
    ps1_claves = set(re.findall(r'"(\w+)"', claves.group(1)))

    assert ps1_prefijos == bash_prefijos
    assert ps1_claves == bash_claves


# --- parar y reiniciar un motor -------------------------------------------------
#
# Lo anterior lee los archivos; esto corre las funciones del .ps1 en PowerShell con el sistema de
# mentira: qué puerto escucha, quién es el dueño y si es de Daimon. Lo que no cubre es Windows.

_FALSO = r"""
$ast = [Management.Automation.Language.Parser]::ParseFile($env:PS1, [ref]$null, [ref]$null)
$ast.FindAll({ $args[0] -is [Management.Automation.Language.FunctionDefinitionAst] }, $false) |
    ForEach-Object { Invoke-Expression $_.Extent.Text }
$SERVICE_PORTS = Invoke-Expression ($ast.Find({
    $args[0] -is [Management.Automation.Language.AssignmentStatementAst] -and
    $args[0].Left.Extent.Text -eq '$SERVICE_PORTS' }, $false).Right.Extent.Text)
$script:vivo = $env:VIVO -eq "1"
function Get-ScopedEnv { param($n, $d) return $d }
function Get-EnvPort { param($n, $d) return [int]$d }
function Start-Sleep { }
function Get-OwnerPid { if ($script:vivo) { return 4321 } }
function Test-OwnService { return $env:AJENO -ne "1" }
function Test-Listening { return $script:vivo }
function taskkill { Write-Host "mata $($args -join ' ')"; $global:LASTEXITCODE = 0; if ($env:TERCO -ne "1") { $script:vivo = $false } }
function Start-One { param($Svc) Write-Host "arranca $Svc"; return 0 }
function Wait-For { param($Svc) return $true }
$limite = Get-Date
function Get-Date { $script:limite = $script:limite.AddSeconds(5); return $script:limite }
exit (Invoke-Expression $env:LLAMADA)
"""


def _powershell(llamada: str, **mundo: str) -> tuple[int, str]:
    pwsh = shutil.which("pwsh")
    if not pwsh:
        pytest.skip("sin PowerShell")
    hecho = subprocess.run(
        [pwsh, "-NoProfile", "-NonInteractive", "-Command", _FALSO],
        env={**os.environ, "PS1": str(PS1), "LLAMADA": llamada, "VIVO": "1", **mundo},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return hecho.returncode, hecho.stdout + hecho.stderr


@pytest.mark.parametrize("svc", ["llm", "nucleo"])
def test_stop_one_para_el_motor_y_no_lo_vuelve_a_prender(svc: str) -> None:
    codigo, salida = _powershell(f"Invoke-StopOne {svc}")
    assert (codigo, "mata /T /F /PID 4321" in salida, "arranca" in salida) == (0, True, False), salida


def test_stop_one_sin_nada_corriendo_no_es_un_error() -> None:
    codigo, salida = _powershell("Invoke-StopOne llm", VIVO="0")
    assert (codigo, "mata" in salida, "no estaba corriendo" in salida) == (0, False, True), salida


def test_stop_one_no_toca_un_proceso_ajeno_ni_otro_servicio() -> None:
    codigo, salida = _powershell("Invoke-StopOne llm", AJENO="1")
    assert (codigo, "mata" in salida) == (1, False), salida
    codigo, salida = _powershell("Invoke-StopOne hostrs")
    assert (codigo, "mata" in salida) == (2, False), salida


def test_si_el_motor_no_suelta_el_puerto_lo_dice_y_no_arranca_otro_encima() -> None:
    codigo, salida = _powershell("Invoke-RestartOne llm", TERCO="1")
    assert (codigo, "sigue en :8000" in salida, "arranca" in salida) == (1, True, False), salida


@pytest.mark.parametrize("svc", ["whisper", "llm", "nucleo"])
def test_restart_one_reinicia_los_mismos_que_el_bash(svc: str) -> None:
    codigo, salida = _powershell(f"Invoke-RestartOne {svc}")
    assert codigo == 0, salida
    assert salida.index("mata") < salida.index(f"arranca {svc}")


def test_restart_one_rechaza_a_los_demas() -> None:
    codigo, salida = _powershell("Invoke-RestartOne hostrs")
    assert (codigo, "mata" in salida) == (2, False), salida


def test_el_puerto_del_modelo_llega_a_quien_lo_sirve_y_a_quien_lo_usa() -> None:
    """Con el puerto leído de una variable, un 8000 escrito a mano deja al host hablándole a nadie."""
    texto = PS1.read_text(encoding="utf-8")
    assert '"DAIMON_LLM_PORT" = [string]$port' in texto
    assert "127.0.0.1:8000" not in texto


# --- la app instalada en Windows ------------------------------------------------


@pytest.fixture
def instalada(tmp_path: Path) -> Path:
    """La carpeta de la app como queda después de abrirla y elegir un modelo desde Cerebro → Modelos."""
    (tmp_path / "scripts").mkdir()
    texto = PS1.read_text(encoding="utf-8-sig").split("\n# Despacho\n", 1)[0]
    (tmp_path / "scripts/daimon.ps1").write_text(texto, encoding="utf-8-sig")
    (tmp_path / "PAQUETE").touch()
    (tmp_path / "services/host").mkdir(parents=True)
    (tmp_path / "services/host/.env").write_text(
        "DAIMON_LLM_PORT=18000\nDAIMON_WHISPER_PORT=18001\nDAIMON_WHISPER_BIN=/app/oido/whisper-server.exe\n", encoding="utf-8"
    )
    (tmp_path / ".daimon-runtime").mkdir()
    (tmp_path / ".daimon-runtime/local-model.env").write_text(
        "DAIMON_LLAMA_BIN=/m/motor/bin/llama-server.exe\nDAIMON_LLM_GGUF=/m/qwen.gguf\n", encoding="utf-8"
    )
    return tmp_path


def _en(carpeta: Path, llamada: str) -> str:
    pwsh = shutil.which("pwsh")
    if not pwsh:
        pytest.skip("sin PowerShell")
    limpio = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    hecho = subprocess.run(
        [pwsh, "-NoProfile", "-NonInteractive", "-Command", f". '{carpeta}/scripts/daimon.ps1'; {llamada}"],
        env={**limpio, "HOME": str(carpeta / "casa")}, capture_output=True, text=True, timeout=60, check=False,
    )  # fmt: skip
    assert not hecho.stderr, hecho.stderr
    return hecho.stdout.strip().replace("\\", "/")


def test_la_app_instalada_no_busca_la_pantalla_ni_el_entorno_de_voz_del_clon(instalada: Path) -> None:
    assert "shell" not in _en(instalada, "(Get-Services) -join ' '").split()
    assert _en(instalada, "Resolve-VoicePython") == f"{instalada}/services/host/.venv/Scripts/python.exe"
    (instalada / "PAQUETE").unlink()
    assert "shell" in _en(instalada, "(Get-Services) -join ' '").split()
    assert _en(instalada, "Resolve-VoicePython") == f"{instalada}/scripts/.venv-voice/Scripts/python.exe"


def test_el_modelo_y_el_oido_salen_de_donde_los_deja_la_app(instalada: Path) -> None:
    assert _en(instalada, "Resolve-LlamaBin") == "/m/motor/bin/llama-server.exe"
    assert "/m/qwen.gguf" in _en(instalada, "Get-LlmSetting DAIMON_LLM_GGUF")
    assert _en(instalada, "Resolve-WhisperBin") == "/app/oido/whisper-server.exe"
    assert _en(instalada, "Resolve-WhisperModel") == f"{instalada}/casa/models/daimon/whisper/ggml-small.bin"
    # start-llm.ps1 completa el `$HOME` de ese archivo: sin hacerlo acá, `status` da por faltante un modelo que anda.
    (instalada / ".daimon-runtime/local-model.env").write_text('DAIMON_LLM_GGUF="$HOME/qwen.gguf"\n', encoding="utf-8")
    assert _en(instalada, "Get-LlmSetting DAIMON_LLM_GGUF") == f"{instalada}/casa/qwen.gguf"


def test_un_puerto_cerrado_se_sabe_sin_consultas_lentas(instalada: Path) -> None:
    """En Windows la consulta del dueño tarda segundos y da error si no hay nadie: `status` llegó a tardar 49."""
    lentas = "function Get-NetTCPConnection { Write-Host lenta; throw 'nadie' }; function netstat { Write-Host lenta };"
    with socket.create_server(("127.0.0.1", 0)) as abierto:
        puerto = abierto.getsockname()[1]
        assert _en(instalada, f"{lentas} Test-Listening {puerto}") == "True"
        assert "lenta" in _en(instalada, f"{lentas} Get-OwnerPid {puerto}")
    assert _en(instalada, f"{lentas} Test-Listening {puerto}; Get-OwnerPid {puerto}") == "False"
    # Ollama casi nunca está, y se le preguntaba en cada arranque.
    pedido = "function Invoke-RestMethod { Write-Host pregunta };"
    assert _en(instalada, f"{pedido} $env:DAIMON_OLLAMA_URL='http://127.0.0.1:{puerto}'; Get-OllamaLoaded") == ""
    assert _en(instalada, f"{pedido} $env:DAIMON_OLLAMA_URL='http://otra-compu:{puerto}'; Get-OllamaLoaded") == "pregunta"


@pytest.mark.parametrize(("vivos", "avisa"), [("", False), ("4321", True)])
def test_con_ollama_solo_avisa_de_un_motor_que_existe(instalada: Path, vivos: str, avisa: bool) -> None:
    falsos = f"function Get-ServicePids {{ $p = @({vivos}); return ,$p }}; function Test-OllamaReady {{ return $true }};"
    dicho = _en(instalada, f"{falsos} $env:DAIMON_LLM_PROVIDER='ollama'; Start-One llm")
    assert ("AVISO" in dicho) is avisa, dicho


def test_reconoce_su_oido_por_el_puerto_y_no_el_de_otro_daimon(instalada: Path) -> None:
    linea = r"C:\app\whisper-server.exe -m x --host 127.0.0.1 --port {} -l es"
    for puerto, propio in (("18001", "True"), ("8001", "False")):
        orden = f"Test-ServiceCommand whisper '{linea.format(puerto)}' (Get-PortOf whisper)"
        assert _en(instalada, orden) == propio, puerto

