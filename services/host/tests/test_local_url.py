"""La lista de lo que es «esta máquina», compartida por la visión y el código fijo."""

from __future__ import annotations

import pytest

from daimon_host.local_url import is_local_url


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:8000/v1", "http://localhost:8005", "http://[::1]:8005", "http://LOCALHOST:1"]
)
def test_this_machine(url):
    assert is_local_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "http://10.0.0.5:8000",
        "http://localhost.ejemplo.com",
        "http://127.0.0.1.nip.io",
        "",
        "no es una url",
        "http://[::1",
    ],
)
def test_not_this_machine(url):
    assert not is_local_url(url)
