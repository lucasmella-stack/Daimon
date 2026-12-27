"""La tarjeta del error, contra lo que copió GLM-OCR de tres capturas reales (12/11/2026)."""

from __future__ import annotations

import pytest

from daimon_host.error_card import error_card, trim_around_errors
from daimon_host.vision_captioner import clean_ocr_text

# Lo que devolvió daimon-ocr, tal cual (con las marcas de bloque que agrega).

PYTEST = '\n```bash\n$ python -m pytest tests/test_mail.py -q\nF.                                 [100%]\n============================ FAILURES =============================\n_____ test_send_mail_logs_access _____\n\n    def test_send_mail_logs_access(client):\n>       resp = client.put("/v1/mail/client", json={"code": "abc", "state": "x1"})\nE       KeyError: \'MAIL_VAULT_KEY\'\n\ndaimon_host/mail/vault.py:42: KeyError\n============================ short test summary info =============================\nFAILED tests/test_mail.py::test_send_mail_logs_access - KeyError: \'MAIL_VAULT_KEY\'\n1 failed, 1 passed in 0.31s\n```'
TSC = "\n```bash\nlucas@daimon:~/app$ npx tsc --noEmit\nsrc/routes/chat.ts:48:17 - error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.\nType 'undefined' is not assignable to type 'string'.\n\n48    sendMessage(draft.text);\n                ~~~~~~~~\n\nsrc/state/session.ts:12:3 - error TS2322: Type 'number' is not assignable to type 'string'.\n\n12    id: Date.now(),\n    ~\n\nFound 2 errors in 2 files.\n\nErrors  Files\n    1  src/routes/chat.ts:48\n    1  src/state/session.ts:12\nlucas@daimon:~/app$\n```"
RUST = "\n```python\nlucas@daimon:~/motor$ cargo build\nCompiling motor v0.3.1 (/home/ana/motor)\nerror[E0308]: mismatched types\n--> src/cola.rs:27:20\n|\n27 |         let n: u32 = self.tareas.len();\n|                ---  ^^^^^^^^^^^^^^^^^^^ expected `u32`, found `usize`\n|                |\n|                expected due to this\n|\nhelp: you can convert a `usize` to a `u32` and panic if the converted value doesn't fit\n|\n27 |         let n: u32 = self.tareas.len().try_into().unwrap();\n|                                ++++++++++++++++++++\n\nFor more information about this error, try `rustc --explain E0308`.\nerror: could not compile `motor` (lib) due to 1 previous error\nlucas@daimon:~/motor$\n```"


def _card(raw: str) -> str:
    return error_card(clean_ocr_text(raw)).render()


def test_pytest():
    assert _card(PYTEST) == (
        "Tarjeta del error (sacada del texto copiado):\n"
        "- comando: python -m pytest tests/test_mail.py -q\n"
        "- error: KeyError: 'MAIL_VAULT_KEY'\n"
        "- dónde: daimon_host/mail/vault.py:42\n"
        "- prueba que falla: tests/test_mail.py::test_send_mail_logs_access\n"
        "- resumen: 1 failed, 1 passed in 0.31s"
    )


def test_typescript_keeps_each_error_with_its_code_and_place():
    assert _card(TSC) == (
        "Tarjeta del error (sacada del texto copiado):\n"
        "- comando: npx tsc --noEmit\n"
        "- error: error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'\n"
        "- error: error TS2322: Type 'number' is not assignable to type 'string'\n"
        "- dónde: src/routes/chat.ts:48, src/state/session.ts:12\n"
        "- resumen: Found 2 errors in 2 files."
    )


def test_rust_glues_the_label_to_its_error():
    assert _card(RUST) == (
        "Tarjeta del error (sacada del texto copiado):\n"
        "- comando: cargo build\n"
        "- error: error[E0308]: mismatched types (expected `u32`, found `usize`)\n"
        "- dónde: src/cola.rs:27\n"
        "- resumen: could not compile `motor` (lib) due to 1 previous error"
    )


def test_a_python_traceback_names_the_file_and_line():
    text = (
        "Traceback (most recent call last):\n"
        '  File "app/main.py", line 12, in <module>\n'
        "    run()\n"
        "ValueError: invalid literal for int() with base 10: 'x'"
    )
    card = error_card(text)
    assert card.errors == ["ValueError: invalid literal for int() with base 10: 'x'"]
    assert card.places == ["app/main.py:12"]


@pytest.mark.parametrize(
    ("text", "error"),
    [
        ("npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree", "npm ERR! code ERESOLVE"),
        ("fatal: not a git repository (or any of the parent directories): .git", "fatal: not a git repository"),
    ],
)
def test_other_tools_errors(text, error):
    assert error_card(text).errors[0].startswith(error)


def test_without_an_error_there_is_no_card():
    text = "Bienvenido a Daimon\nAbrí http://127.0.0.1:8005/v1/models para ver los modelos\nversión 0.3.1"
    card = error_card(text)
    assert not card and card.places == []


def test_a_url_with_a_port_is_not_a_place():
    card = error_card("error: connect ECONNREFUSED https://api.deepseek.com:443/v1")
    assert card and card.places == []


def test_trim_keeps_the_error_neighbourhood_and_says_what_it_cut():
    lines = [f"linea {i}" for i in range(40)]
    lines[20] = "src/a.ts:3:1 - error TS1005: ';' expected."
    excerpt, dropped = trim_around_errors("\n".join(lines))
    assert excerpt.splitlines() == [
        "…",
        *[f"linea {i}" for i in range(17, 20)],
        lines[20],
        *[f"linea {i}" for i in range(21, 24)],
        "…",
    ]
    assert dropped == 33


def test_trim_without_errors_returns_the_text_untouched():
    assert trim_around_errors("hola\nchau") == ("hola\nchau", 0)


def test_a_pytest_failure_line_is_not_taken_for_the_command():
    # Sin el `$ cmd` en la captura, el `>` de pytest se tomaba por el comando (/optimus, 12/11).
    text = ">       resp = client.put('/v1/mail')\nE       KeyError: 'MAIL_VAULT_KEY'\napp/vault.py:42: KeyError"
    card = error_card(text)
    assert card.command == "" and card.errors == ["KeyError: 'MAIL_VAULT_KEY'"]
    assert error_card("PS C:\\app> npm test\nnpm ERR! code 1").command == "npm test"


def test_two_tests_with_the_same_prefix_are_both_kept():
    text = "FAILED tests/test_mail.py::test_send_mail - x\nFAILED tests/test_mail.py::test_send_mail_logs_access - y"
    assert error_card(text).failed_tests == [
        "tests/test_mail.py::test_send_mail",
        "tests/test_mail.py::test_send_mail_logs_access",
    ]


def test_the_more_specific_error_replaces_the_shorter_one():
    card = error_card("error TS1005: ';' expected\nerror TS1005: ';' expected. Did you mean ','?")
    assert card.errors == ["error TS1005: ';' expected. Did you mean ','?"]
