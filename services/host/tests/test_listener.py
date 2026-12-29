"""El aviso de «ya no hay nadie» corta la conexión con el modelo, y sólo la de ese pedido."""

from __future__ import annotations

import socket
from types import SimpleNamespace

import pytest

from daimon_host.listener import NobodyListens, Notice, gone, hanging_up, still_there


@pytest.fixture
def notice():
    notice = Notice()
    token = gone.set(notice)
    yield notice
    gone.reset(token)


@pytest.fixture
def line():
    """Una conexión: la punta de acá y la del modelo."""
    ours, theirs = socket.socketpair()
    theirs.settimeout(1)
    with ours, theirs:
        yield ours, theirs


def _opened(connection: socket.socket) -> dict:
    return {"return_value": SimpleNamespace(get_extra_info=lambda _what: connection)}


@pytest.mark.parametrize("left", ["antes", "después"])
def test_leaving_cuts_the_connection_even_if_it_was_just_opening(notice, line, left):
    ours, theirs = line
    with hanging_up() as trace:
        if left == "antes":
            notice.set()
        trace("connection.connect_tcp.complete", _opened(ours))
        trace("http11.receive_response_headers.complete", {"return_value": (b"HTTP/1.1", 200, b"OK", [])})
        if left == "después":
            notice.set()
        assert theirs.recv(1) == b""
        with pytest.raises(NobodyListens):
            still_there()


def test_once_encrypted_that_is_the_connection_to_cut(notice, line):
    ours, theirs = line
    plain, _other = socket.socketpair()
    with plain, _other, hanging_up() as trace:
        trace("connection.connect_tcp.complete", _opened(plain))
        trace("connection.start_tls.complete", _opened(ours))
        notice.set()
        assert theirs.recv(1) == b""


def test_leaving_after_the_answer_does_not_touch_what_is_no_longer_ours(notice, line):
    ours, theirs = line
    with hanging_up() as trace:
        trace("connection.connect_tcp.complete", _opened(ours))
    notice.set()
    ours.sendall(b"x")
    assert theirs.recv(1) == b"x"


def test_a_connection_the_other_side_already_closed_is_not_a_failure(notice, line):
    ours, _theirs = line
    with hanging_up() as trace:
        trace("connection.connect_tcp.complete", _opened(ours))
        ours.close()
        notice.set()


def test_without_notice_there_is_always_someone(line):
    """Los bots y lo que corre solo: nadie los espera, y nadie los corta."""
    with hanging_up() as trace:
        trace("connection.connect_tcp.complete", _opened(line[0]))
    still_there()
