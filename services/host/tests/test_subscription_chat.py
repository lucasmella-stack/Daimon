"""El chat con los programas de suscripción (Claude Code, Gemini por Antigravity).

«debo poder usar los modelos en todas partes, los de suscripción también en el chat». Hasta acá sólo
el Editor y Work los usaban. En el chat contestan sin herramientas, en una carpeta vacía: charlar no toca nada.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from daimon_host.backends import ChatMessage, subscription_cli
from daimon_host.backends.subscription_cli import (
    SubscriptionCliBackend,
    parse_program_ref,
)


class Recorder:
    def __init__(self, stdout: str, code: int = 0) -> None:
        self.stdout, self.code = stdout, code
        self.calls: list[tuple[list[str], Path]] = []
        self.stdins: list[str | None] = []
        self.systems: list[str | None] = []

    def __call__(
        self, args: list[str], cwd: Path, env: dict[str, str], timeout: float, stdin: str | None = None
    ) -> tuple[int, str, str]:
        self.calls.append((args, cwd))
        self.stdins.append(stdin)
        # El system va en un archivo que se borra al terminar: se lee acá, mientras existe.
        self.systems.append(
            Path(args[args.index("--system-prompt-file") + 1]).read_text() if "--system-prompt-file" in args else None
        )
        return self.code, self.stdout, ""


def test_la_eleccion_del_desplegable_dice_programa_y_modelo():
    assert parse_program_ref("program:claude-code:opus") == ("claude-code", "opus")
    assert parse_program_ref("program:antigravity") == ("antigravity", None)
    assert parse_program_ref("deepseek-flash") is None
    assert parse_program_ref("program:otro") is None
    # Un modelo con forma de bandera no llega a la consola.
    assert parse_program_ref("program:claude-code:--dangerously-skip-permissions") == ("claude-code", None)


def test_claude_contesta_sólo_con_la_web_y_con_la_charla_entera(tmp_path):
    runner = Recorder(json.dumps({"type": "result", "result": "¡Hola, Lucas!", "is_error": False}))
    backend = SubscriptionCliBackend("claude-code", "opus", runner=runner, workdir=tmp_path)
    reply = backend.generate(
        [
            ChatMessage(role="system", content="Sos Daimon."),
            ChatMessage(role="user", content="hola"),
            ChatMessage(role="assistant", content="¿Qué tal?"),
            ChatMessage(role="user", content="¿cómo me llamo?"),
        ]
    )
    assert reply.content == "¡Hola, Lucas!"
    args, cwd = runner.calls[0]
    assert args[:2] == ["claude", "-p"]
    # 20/12: con Claude elegido, buscar en la web lo hace Claude; archivos y consola, nunca.
    assert args[args.index("--tools") + 1] == "WebSearch,WebFetch"
    assert args[args.index("--allowedTools") + 1] == "WebSearch,WebFetch"
    assert args[args.index("--model") + 1] == "opus"
    assert runner.systems[0] == "Sos Daimon."
    assert "--no-session-persistence" in args
    prompt = runner.stdins[0]
    assert "hola" in prompt and "¿Qué tal?" in prompt and prompt.rstrip().endswith("¿cómo me llamo?")
    assert cwd == tmp_path


def test_un_mensaje_que_empieza_con_guion_no_es_una_opcion_de_claude(tmp_path):
    # 20/12: `claude -p "--version"` contestaba «2.1.346 (Claude Code)»: el pedido se leía como opción. Va por stdin.
    runner = Recorder(json.dumps({"type": "result", "result": "Ok.", "is_error": False}))
    backend = SubscriptionCliBackend("claude-code", None, runner=runner, workdir=tmp_path)
    backend.generate([ChatMessage(role="user", content="--version")])
    args, _ = runner.calls[0]
    assert "--version" not in args
    assert runner.stdins[0] == "--version"


def test_si_el_programa_se_cuelga_lo_dice_como_falla(tmp_path):
    def hung(args, cwd, env, timeout, stdin=None):
        raise subprocess.TimeoutExpired(args, timeout)

    backend = SubscriptionCliBackend("claude-code", None, runner=hung, workdir=tmp_path)
    with pytest.raises(RuntimeError, match="no contestó"):
        backend.generate([ChatMessage(role="user", content="hola")])


def test_un_system_largo_no_pasa_por_la_linea_de_comandos(tmp_path):
    # 20/12: con el contexto entero de Daimon el chat con Claude «falló» sin dejar rastro. Un solo argumento de más de
    # 128 KB no se puede pasar en Linux («Argument list too long»): el system va en un archivo.
    runner = Recorder(json.dumps({"type": "result", "result": "Ok.", "is_error": False}))
    backend = SubscriptionCliBackend("claude-code", None, runner=runner, workdir=tmp_path)
    huge = "Sos Daimon. " * 20_000
    backend.generate([ChatMessage(role="system", content=huge), ChatMessage(role="user", content="hola")])
    args, _ = runner.calls[0]
    assert max(len(arg.encode()) for arg in args) < 128 * 1024
    assert runner.systems[0] == huge.strip()


def test_si_el_programa_no_arranca_queda_en_el_registro(tmp_path, caplog):
    def broken(args, cwd, env, timeout, stdin=None):
        raise OSError(7, "Argument list too long")

    backend = SubscriptionCliBackend("claude-code", None, runner=broken, workdir=tmp_path)
    with caplog.at_level("WARNING", logger="daimon-host.subscription"), pytest.raises(RuntimeError, match="no arrancó"):
        backend.generate([ChatMessage(role="user", content="hola")])
    assert "Argument list too long" in caplog.text


def test_gemini_contesta_en_modo_plan_y_encerrado(tmp_path):
    runner = Recorder("Buen día.\n")
    backend = SubscriptionCliBackend("antigravity", None, runner=runner, workdir=tmp_path)
    reply = backend.generate([ChatMessage(role="user", content="hola")])
    assert reply.content == "Buen día."
    args, _ = runner.calls[0]
    assert args[:2] == ["agy", "-p"]
    assert args[args.index("--mode") + 1] == "plan"
    assert "--sandbox" in args
    assert "--model" not in args


def test_si_el_programa_falla_lo_dice_sin_inventar_respuesta(tmp_path):
    runner = Recorder(json.dumps({"type": "result", "result": "Not logged in", "is_error": True}), code=1)
    backend = SubscriptionCliBackend("claude-code", None, runner=runner, workdir=tmp_path)
    with pytest.raises(RuntimeError, match="Not logged in"):
        backend.generate([ChatMessage(role="user", content="hola")])


def test_el_chat_contesta_con_el_programa_elegido(client, monkeypatch):
    """De punta a punta: el desplegable manda `program:claude-code:sonnet` y contesta Claude Code, no la nube."""
    from daimon_host import chat_pipeline
    from daimon_host.backends import subscription_cli

    monkeypatch.setattr(chat_pipeline, "_fetch_tool_knowledge", lambda _q: (None, None))
    runner = Recorder(json.dumps({"type": "result", "result": "Te contesto con tu suscripción.", "is_error": False}))
    original = subscription_cli.SubscriptionCliBackend.__init__

    def with_fake_runner(self, program, model, **kwargs):
        original(self, program, model, runner=runner, workdir=Path("."))

    monkeypatch.setattr(subscription_cli.SubscriptionCliBackend, "__init__", with_fake_runner)
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hola"}], "cloud_model": "program:claude-code:sonnet"},
    ).json()
    assert resp["choices"][0]["message"]["content"] == "Te contesto con tu suscripción."
    assert runner.calls and runner.calls[0][0][0] == "claude"
    assert runner.calls[0][0][runner.calls[0][0].index("--model") + 1] == "sonnet"


def test_la_escalada_con_tope_de_tokens_no_rompe_la_suscripcion(tmp_path):
    """20/12: con Claude elegido, cada turno de voz decía «nube falló» y contestaba el local.
    La escalada le pasa tope de tokens y temperatura a la nube, y el programa de suscripción no
    los aceptaba: `generate() got an unexpected keyword argument 'max_tokens'`."""
    from daimon_host.escalation import _generate_cloud

    runner = Recorder(json.dumps({"type": "result", "result": "Acá estoy.", "is_error": False}))
    backend = SubscriptionCliBackend("claude-code", "opus", runner=runner, workdir=tmp_path)

    reply = _generate_cloud(
        backend, [ChatMessage(role="user", content="contame un chiste")], None, max_tokens=300, temperature=0.7
    )

    assert reply.content == "Acá estoy."


def test_en_windows_el_chat_abre_el_programa_y_si_no_puede_dice_por_que(tmp_path, monkeypatch):
    monkeypatch.setattr(subscription_cli.shutil, "which", lambda _name: "agy")
    say = "import sys; sys.stdout.buffer.write('¡Hola!'.encode())"
    monkeypatch.setattr(subscription_cli, "runnable", lambda _args, _env: [sys.executable, "-c", say])
    backend = SubscriptionCliBackend("antigravity", None, workdir=tmp_path)
    question = [ChatMessage(role="user", content="hola")]
    assert backend.generate(question).content == "¡Hola!"

    def too_long(_args, _env):
        raise ValueError("el pedido a agy es demasiado largo para Windows")

    monkeypatch.setattr(subscription_cli, "runnable", too_long)
    with pytest.raises(RuntimeError, match="agy: no arrancó .*demasiado largo"):
        backend.generate(question)


def test_un_byte_que_no_es_utf8_no_tira_la_respuesta(tmp_path, monkeypatch):
    # En Windows un programa puede escribir en la página de códigos del país.
    say = r"import sys; sys.stdout.buffer.write(b'\xa1Hola!')"
    monkeypatch.setattr(subscription_cli.shutil, "which", lambda _name: "agy")
    monkeypatch.setattr(subscription_cli, "runnable", lambda _args, _env: [sys.executable, "-c", say])
    backend = SubscriptionCliBackend("antigravity", None, workdir=tmp_path)
    assert backend.generate([ChatMessage(role="user", content="hola")]).content == "\ufffdHola!"
