"""La visión del modelo local ciego: GLM-OCR copia el texto y Qwen3-VL describe (12/11/2026).

Tiene que caer en `VisionCaptionerError` ante cualquier falla de los dos, nunca en algo que quien
llama no espera: una visión caída no puede romper el turno del chat.
"""

from __future__ import annotations

import threading
import time

import pytest

from daimon_host.vision_captioner import (
    DESCRIBE_MODEL,
    OCR_MODEL,
    TRUST_NOTE,
    VisionCaptioner,
    VisionCaptionerError,
    build_vision_captioner,
)

ERROR_TEXT = "FAILED tests/test_mail.py::test_send - KeyError: 'MAIL_VAULT_KEY'\n1 failed, 1 passed"


def _by_model(answers: dict, seen: list | None = None):
    """Un post_fn que contesta según el modelo pedido (y anota qué le pidieron)."""

    def post(url, payload):
        if seen is not None:
            seen.append((url, payload))
        answer = answers[payload["model"]]
        if isinstance(answer, Exception):
            raise answer
        return {"choices": [{"message": {"content": answer}}]}

    return post


def test_the_caption_has_the_description_and_the_exact_text():
    captioner = VisionCaptioner(
        post_fn=_by_model({DESCRIBE_MODEL: "Una terminal con una prueba de pytest fallada.", OCR_MODEL: ERROR_TEXT})
    )
    out = captioner.caption("data:image/png;base64,xx")
    assert out == (
        f"Una terminal con una prueba de pytest fallada.\n\nTexto visible, copiado tal cual:\n{ERROR_TEXT}"
        f"\n\n{TRUST_NOTE}"
    )


def test_each_model_gets_the_image_and_its_own_prompt():
    seen: list = []
    captioner = VisionCaptioner(
        base_url="http://127.0.0.1:8005", post_fn=_by_model({DESCRIBE_MODEL: "d", OCR_MODEL: ERROR_TEXT}, seen)
    )
    captioner.caption("data:image/png;base64,xx")
    assert {url for url, _ in seen} == {"http://127.0.0.1:8005/v1/chat/completions"}
    by_model = {payload["model"]: payload for _, payload in seen}
    assert set(by_model) == {DESCRIBE_MODEL, OCR_MODEL}
    for payload in by_model.values():
        content = payload["messages"][0]["content"]
        assert {"type": "image_url", "image_url": {"url": "data:image/png;base64,xx"}} in content
    assert "Transcribí" in by_model[OCR_MODEL]["messages"][0]["content"][1]["text"]
    assert by_model[OCR_MODEL]["max_tokens"] > by_model[DESCRIBE_MODEL]["max_tokens"]


def test_the_two_models_are_asked_at_the_same_time():
    inside = []
    lock = threading.Lock()
    both_inside = threading.Event()

    def post(url, payload):
        with lock:
            inside.append(payload["model"])
            if len(inside) == 2:
                both_inside.set()
        assert both_inside.wait(2), "el segundo modelo no se pidió mientras el primero trabajaba"
        return {"choices": [{"message": {"content": "listo, con texto"}}]}

    start = time.monotonic()
    VisionCaptioner(post_fn=post).caption("data:image/png;base64,xx")
    assert time.monotonic() - start < 2


def test_a_photo_without_text_keeps_only_the_description():
    captioner = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Un perro en una plaza.", OCR_MODEL: " - "}))
    assert captioner.caption("data:image/png;base64,xx") == "Un perro en una plaza."


@pytest.mark.parametrize("broken", [ConnectionError("nadie en :8005"), RuntimeError("boom")])
def test_if_one_model_fails_the_other_is_enough(broken):
    only_ocr = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: broken, OCR_MODEL: ERROR_TEXT}))
    assert only_ocr.caption("x") == f"Texto visible, copiado tal cual:\n{ERROR_TEXT}"
    only_description = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: broken}))
    assert only_description.caption("x") == "Una terminal."


@pytest.mark.parametrize(
    "answers",
    [
        {DESCRIBE_MODEL: ConnectionError("caído"), OCR_MODEL: ConnectionError("caído")},
        {DESCRIBE_MODEL: "  ", OCR_MODEL: ""},
    ],
    ids=["los-dos-caidos", "los-dos-vacios"],
)
def test_if_nothing_usable_comes_back_it_is_a_captioner_error(answers):
    with pytest.raises(VisionCaptionerError):
        VisionCaptioner(post_fn=_by_model(answers)).caption("x")


def test_a_malformed_response_is_a_failure_of_that_model():
    def post(url, payload):
        return (
            {"unexpected": "shape"} if payload["model"] == OCR_MODEL else {"choices": [{"message": {"content": "ok"}}]}
        )

    assert VisionCaptioner(post_fn=post).caption("x") == "ok"


def test_a_model_can_be_turned_off():
    seen: list = []
    captioner = VisionCaptioner(ocr_model="", post_fn=_by_model({DESCRIBE_MODEL: "Una foto."}, seen))
    assert captioner.caption("x") == "Una foto."
    assert [p["model"] for _, p in seen] == [DESCRIBE_MODEL]
    with pytest.raises(VisionCaptionerError):
        VisionCaptioner(ocr_model="", describe_model="").caption("x")


def test_real_http_path_wraps_transport_errors_as_vision_captioner_error():
    # Sin post_fn: el camino real contra un puerto donde no escucha nadie (falla rápido).
    captioner = VisionCaptioner(base_url="http://127.0.0.1:39217", timeout=2.0)
    with pytest.raises(VisionCaptionerError):
        captioner.caption("data:image/png;base64,xx")


def test_the_environment_sets_url_models_and_timeout(monkeypatch):
    monkeypatch.setenv("DAIMON_VISION_BASE_URL", "http://127.0.0.1:9999")
    monkeypatch.setenv("DAIMON_VISION_OCR_MODEL", "")
    monkeypatch.setenv("DAIMON_VISION_TIMEOUT", "45")
    captioner = build_vision_captioner()
    assert (captioner.base_url, captioner.ocr_model, captioner.describe_model, captioner.timeout) == (
        "http://127.0.0.1:9999",
        None,
        DESCRIBE_MODEL,
        45.0,
    )
    monkeypatch.setenv("DAIMON_VISION_DISABLED", "1")
    assert build_vision_captioner() is None


def test_by_default_it_talks_to_the_vision_router():
    monkeypatch_free = VisionCaptioner()
    assert monkeypatch_free.base_url == "http://127.0.0.1:8005"
    assert (monkeypatch_free.ocr_model, monkeypatch_free.describe_model) == ("daimon-ocr", "daimon-vista")


def test_the_copied_text_wins_only_when_there_is_a_description_to_contradict():
    alone = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: ConnectionError("x"), OCR_MODEL: ERROR_TEXT}))
    assert TRUST_NOTE not in alone.caption("x")


# -- la limpieza del texto copiado: menos que leer para Mellum, nada de lo que importa ----------

from daimon_host.vision_captioner import clean_ocr_text  # noqa: E402

PYTEST_OCR = (
    "$ python -m pytest tests/test_mail.py -q\nF. [100%]\n"
    + "=" * 72
    + "\nFAILURES "
    + "=" * 60
    + "\n_____ test_send _____\n\n```python\ndef test_send(client):\n"
    + ">     resp = client.put('/v1/mail/client')\nE       KeyError: 'MAIL_VAULT_KEY'\n\n"
    + "daimon_host/mail/vault.py:42: KeyError\n"
    + "=" * 72
    + "\n1 failed, 1 passed in 0.31s\n```"
)


def test_the_cleanup_drops_decoration_and_keeps_every_fact():
    out = clean_ocr_text(PYTEST_OCR)
    assert "=====" not in out and "```" not in out and "_____" not in out
    for fact in (
        "python -m pytest tests/test_mail.py -q",
        "FAILURES",
        "test_send",
        "KeyError: 'MAIL_VAULT_KEY'",
        "daimon_host/mail/vault.py:42",
        "1 failed, 1 passed",
    ):
        assert fact in out
    assert len(out) < len(PYTEST_OCR) * 0.7


def test_the_cleanup_keeps_indentation_and_code_with_decoration_inside():
    code = 'def f():\n    assert s == "-----"\n    return __init__'
    assert clean_ocr_text(code) == code


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("a\n\n\n\nb", "a\n\nb"),
        ("igual\nigual\nigual\notra", "igual\notra"),
        ("con espacios   \n", "con espacios"),
        ("| a | b |\n|---|---|\n| 1 | 2 |", "| a | b |\n| 1 | 2 |"),
        ("x -- y", "x -- y"),
    ],
)
def test_the_cleanup_small_rules(raw, clean):
    assert clean_ocr_text(raw) == clean


def test_the_caption_carries_the_cleaned_text():
    captioner = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: PYTEST_OCR}))
    out = captioner.caption("x")
    assert "=====" not in out and "KeyError: 'MAIL_VAULT_KEY'" in out


def test_a_short_error_goes_whole_without_a_card():
    # 12/11: en capturas cortas la tarjeta no cambiaba la respuesta y sumaba 100 tokens.
    out = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: ERROR_TEXT})).caption("x")
    assert "Tarjeta del error" not in out and ERROR_TEXT in out
    # Corto pero de muchos renglones: tampoco se recorta.
    many = ERROR_TEXT + "".join(f"\nok {i}" for i in range(30))
    out = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: many})).caption("x")
    assert "ok 29" in out and "Recortado" not in out


def test_a_long_screen_with_an_error_keeps_the_lines_around_it():
    # Una pantalla entera: la tarjeta dice lo esencial y del texto quedan las líneas del error.
    filler = "\n".join(f"linea de log numero {i} sin nada raro" for i in range(80))
    screen = f"{filler}\nE       KeyError: 'MAIL_VAULT_KEY'\ndaimon_host/mail/vault.py:42: KeyError\n{filler}"
    out = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: screen})).caption("x")
    assert "- error: KeyError: 'MAIL_VAULT_KEY'" in out and "- dónde: daimon_host/mail/vault.py:42" in out
    assert "numero 77 sin" in out and "numero 70 sin" not in out
    assert "Recortado: quedaron las líneas alrededor del error" in out
    assert len(out) < len(screen) / 4


def test_a_long_screen_without_an_error_is_not_cut():
    screen = "\n".join(f"un documento largo, renglón {i}" for i in range(120))
    out = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Un documento.", OCR_MODEL: screen})).caption("x")
    assert "Tarjeta del error" not in out and "renglón 60" in out and "Recortado" not in out


def test_the_same_image_is_looked_at_once():
    # Reenviar la misma captura (o la pantalla en vivo sin cambios) costaba otros 17–30 s.
    seen: list = []
    captioner = VisionCaptioner(post_fn=_by_model({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: ERROR_TEXT}, seen))
    first = captioner.caption("data:image/png;base64,AAA")
    assert captioner.caption("data:image/png;base64,AAA") == first and len(seen) == 2
    captioner.caption("data:image/png;base64,BBB")
    assert len(seen) == 4


def test_a_failure_is_not_remembered():
    answers = {DESCRIBE_MODEL: ConnectionError("caído"), OCR_MODEL: ConnectionError("caído")}
    captioner = VisionCaptioner(post_fn=_by_model(answers))
    with pytest.raises(VisionCaptionerError):
        captioner.caption("x")
    answers.update({DESCRIBE_MODEL: "Una terminal.", OCR_MODEL: ""})
    assert captioner.caption("x") == "Una terminal."


def test_a_bad_timeout_is_said_in_the_log(monkeypatch, caplog):
    monkeypatch.setenv("DAIMON_VISION_TIMEOUT", "abc")
    with caplog.at_level("WARNING"):
        captioner = build_vision_captioner()
    assert captioner.timeout == 120.0 and "DAIMON_VISION_TIMEOUT" in caplog.text


@pytest.mark.parametrize(
    "url", ["http://192.168.1.20:8005", "https://visión.ejemplo.com", "http://127.0.0.1.nip.io:8005"]
)
def test_a_vision_url_off_this_machine_builds_no_client(monkeypatch, caplog, url):
    """La captura es la pantalla de la persona: una línea olvidada en el `.env` no la manda afuera."""
    monkeypatch.delenv("DAIMON_VISION_DISABLED", raising=False)
    monkeypatch.setenv("DAIMON_VISION_BASE_URL", url)
    with caplog.at_level("WARNING"):
        assert build_vision_captioner() is None
    assert "no es de esta máquina" in caplog.text


@pytest.mark.parametrize("url", ["http://127.0.0.1:8005", "http://localhost:8005/", "http://[::1]:8005"])
def test_a_vision_url_on_this_machine_builds_the_client(monkeypatch, url):
    monkeypatch.delenv("DAIMON_VISION_DISABLED", raising=False)
    monkeypatch.setenv("DAIMON_VISION_BASE_URL", url)
    assert build_vision_captioner() is not None
