"""El bot hacía las cuentas de cabeza aunque tuviera la calculadora (19/11/2026).

En la app, a Mr. Bot Boss se le preguntó la hora y «cuánto es 15 % de 48.900»: contestó 7335,5
(es 7.335) sin llamar a la calculadora. Ahora la cuenta escrita en el mensaje entra ya resuelta y,
si el número no quedó bien en la respuesta, se agrega la cuenta exacta.
"""

from __future__ import annotations

from test_bots_turn import Provider, _say, bot, make, run, store  # noqa: F401 - fixtures

from daimon_host.tools import calc_guard as guard

PREGUNTA = "Hola. ¿Qué día y qué hora es? Y decime cuánto es 15 % de 48.900."


def test_la_cuenta_del_mensaje_se_resuelve_sola_y_lo_que_no_es_cuenta_no_dispara():
    assert guard.solved_in(PREGUNTA)["resultado"] == "7.335"
    assert guard.solved_in("Hola, ¿qué hora es?") is None
    assert guard.solved_in("Llamame al 11 4567-8901 el 19/11.") is None


def test_el_resultado_cuenta_si_esta_entero_escrito_como_sea():
    result = {"expresion": "(15/100*48900.)", "resultado": "7.335", "exacto": True}
    for bien in ("Es 7.335.", "son 7335 pesos", "$7,335.00", "**7.335**"):
        assert guard.mentions(result, bien), bien
    for mal in ("15% de 48.900 es 7335.5.", "17.335", "7.335,5", "no sé"):
        assert not guard.mentions(result, mal), mal


def test_una_respuesta_que_ya_trae_el_numero_no_se_toca():
    result = guard.solved_in(PREGUNTA)
    assert guard.with_exact_result("Son las 23:18 y da 7.335.", result) == "Son las 23:18 y da 7.335."
    assert guard.with_exact_result("Hola.", None) == "Hola."


def test_el_bot_recibe_la_cuenta_ya_resuelta(store, bot):  # noqa: F811
    provider = Provider(_say("Es jueves, 23:18. El 15 % de 48.900 es 7.335."))

    message, _ = run(make(store, provider), bot["id"], PREGUNTA)

    system = provider.sent[0]["messages"][0]["content"]
    assert "La calculadora ya resolvió la cuenta de este mensaje: (15/100*48900) = 7.335." in system
    assert message["content"] == "Es jueves, 23:18. El 15 % de 48.900 es 7.335."


def test_si_el_bot_escribe_mal_el_numero_se_agrega_la_cuenta_exacta(store, bot):  # noqa: F811
    provider = Provider(_say("Es jueves, 23:18.\n\n15% de 48.900 es 7335.5."))

    message, events = run(make(store, provider), bot["id"], PREGUNTA)

    assert message["content"] == (
        "Es jueves, 23:18.\n\n15% de 48.900 es 7335.5.\n\nCorrección de la calculadora: (15/100*48900) = 7.335"
    )
    # Lo que queda guardado y lo que recibe la pantalla al cerrar es lo corregido.
    assert store.list_messages(bot["id"])[-1]["content"] == message["content"]
    assert events[-1]["message"]["content"] == message["content"]


def test_sin_cuenta_en_el_mensaje_el_turno_es_el_de_siempre(store, bot):  # noqa: F811
    provider = Provider(_say("Hola, soy Ecobot."))

    message, _ = run(make(store, provider), bot["id"], "¿Quién sos?")

    assert "calculadora ya resolvió" not in provider.sent[0]["messages"][0]["content"]
    assert message["content"] == "Hola, soy Ecobot."
