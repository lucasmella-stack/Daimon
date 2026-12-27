"""«Sólo ver» en la puerta, no en la página (16/12): teclado, mouse y portapapeles no llegan al bot."""

from __future__ import annotations

import struct

import pytest

from daimon_host.phone.rfb_view_only import RfbViolation, ViewOnlyFilter

HANDSHAKE = b"RFB 003.008\n" + bytes([2]) + b"R" * 16 + bytes([1])
PIXEL_FORMAT = bytes([0]) + b"\x00" * 19
ENCODINGS = bytes([2, 0]) + struct.pack(">H", 2) + struct.pack(">ii", 0, -223)
UPDATE = bytes([3, 0]) + struct.pack(">HHHH", 0, 0, 1280, 720)
KEY = bytes([4, 1, 0, 0]) + struct.pack(">I", 0x61)
MOUSE = bytes([5, 1]) + struct.pack(">HH", 10, 20)
CLIPBOARD = bytes([6, 0, 0, 0]) + struct.pack(">I", 5) + b"hola!"
FENCE = bytes([248, 0, 0, 0]) + struct.pack(">I", 0) + bytes([3]) + b"abc"


def test_pasa_lo_de_mirar_y_se_descartan_teclado_mouse_y_portapapeles() -> None:
    view = ViewOnlyFilter()
    out = view.feed(HANDSHAKE + PIXEL_FORMAT + ENCODINGS + KEY + UPDATE + MOUSE + CLIPBOARD + FENCE)
    assert out == HANDSHAKE + PIXEL_FORMAT + ENCODINGS + UPDATE + FENCE
    assert view.dropped == 3


def test_con_el_control_pasan_teclado_y_mouse_hasta_que_se_devuelve() -> None:
    mando = [True]
    view = ViewOnlyFilter(lambda: mando[0])
    assert view.feed(HANDSHAKE + KEY + MOUSE) == HANDSHAKE + KEY + MOUSE
    mando[0] = False
    assert view.feed(KEY + MOUSE + UPDATE) == UPDATE
    assert view.dropped == 2


def test_los_mensajes_partidos_en_cualquier_lado_se_arman_igual() -> None:
    stream = HANDSHAKE + UPDATE + KEY + MOUSE + ENCODINGS
    view = ViewOnlyFilter()
    out = b"".join(view.feed(stream[i : i + 3]) for i in range(0, len(stream), 3))
    assert out == HANDSHAKE + UPDATE + ENCODINGS
    assert view.dropped == 2


def test_lo_que_no_es_rfb_corta() -> None:
    with pytest.raises(RfbViolation):
        ViewOnlyFilter().feed(b"GET / HTTP/1.1\r\n")
    with pytest.raises(RfbViolation):
        ViewOnlyFilter().feed(HANDSHAKE + bytes([99, 0, 0, 0]))


def test_el_portapapeles_extendido_de_novnc_no_traba_lo_que_sigue() -> None:
    """noVNC avisa sus formatos con el largo en negativo: leído como u32 eran 4 GB y no pasaba más nada."""
    avisos = b"\x06\x00\x00\x00" + struct.pack(">i", -8) + b"\x1f\x00\x00\x01" + b"\x00" * 4
    pedido = b"\x03\x01" + b"\x00" * 8
    clic = b"\x05\x01\x00\x0a\x00\x0a"

    mirando = ViewOnlyFilter()
    mirando.feed(HANDSHAKE)
    assert mirando.feed(avisos + pedido + clic) == pedido

    con_control = ViewOnlyFilter(lambda: True)
    con_control.feed(HANDSHAKE)
    assert con_control.feed(avisos + pedido + clic) == avisos + pedido + clic


def test_la_tecla_extendida_es_teclado_y_un_portapapeles_enorme_corta() -> None:
    tecla = b"\xff\x00" + b"\x00" * 10
    mirando = ViewOnlyFilter()
    mirando.feed(HANDSHAKE)
    assert mirando.feed(tecla) == b""

    con_control = ViewOnlyFilter(lambda: True)
    con_control.feed(HANDSHAKE)
    assert con_control.feed(tecla) == tecla
    with pytest.raises(RfbViolation):
        con_control.feed(b"\x06\x00\x00\x00" + struct.pack(">I", 0x7FFFFFFF))
