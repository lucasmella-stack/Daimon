"""Tests para el header de auth compartido de los scripts.

El contrato lo fijan services/host-rs/src/auth.rs y
services/host/daimon_host/auth_middleware.py: X-Daimon-Key en toda ruta que no
sea /health (ni el webhook de Telnyx) cuando DAIMON_API_KEY esta seteada.
Estos tests existen porque los scripts se habian quedado SIN ese header y el 401
resultante se disfrazaba de "el stack esta caido".
"""

from __future__ import annotations

import pytest

from scripts import daimon_auth


def test_includes_api_key_header_when_key_is_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_API_KEY", "s3cret")

    assert daimon_auth.host_headers() == {"X-Daimon-Key": "s3cret"}


def test_adds_content_type_when_requested(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_API_KEY", "s3cret")

    assert daimon_auth.host_headers(content_type="application/json") == {
        "Content-Type": "application/json",
        "X-Daimon-Key": "s3cret",
    }


def test_omits_header_when_key_is_absent(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sin key los backends fallan ABIERTO; mandar el header vacio seria peor."""
    monkeypatch.delenv("DAIMON_API_KEY", raising=False)

    assert daimon_auth.host_headers() == {}
    assert daimon_auth.host_headers(content_type="application/json") == {
        "Content-Type": "application/json"
    }


def test_blank_key_is_treated_as_no_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Edge case: DAIMON_API_KEY="   " mandaria un header vacio -> 401 garantizado."""
    monkeypatch.setenv("DAIMON_API_KEY", "   ")

    assert daimon_auth.host_headers() == {}


def test_key_is_trimmed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Un \\n colado al pegar la key rompe la comparacion en tiempo constante."""
    monkeypatch.setenv("DAIMON_API_KEY", "  s3cret\n")

    assert daimon_auth.host_headers() == {"X-Daimon-Key": "s3cret"}


def test_explicit_key_overrides_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_API_KEY", "from-env")

    assert daimon_auth.host_headers("explicit") == {"X-Daimon-Key": "explicit"}
