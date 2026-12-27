"""Daimon con la PC apagada (etapa 3).

El servidor es otro host de Daimon, con el perfil `server` (`DAIMON_PROFILE=server`): sale al mismo relevo con su
propia identidad, contesta sólo charlas y siempre con la nube. La PC lo tiene enlazado (`link`) y copia con
él las charlas (`sync`); el teléfono le habla cuando el relevo dice que la PC no está.
"""

from __future__ import annotations

import os

from ..capabilities import PROFILE_ENV


def is_server() -> bool:
    """¿Este host es el servidor que contesta con la PC apagada?"""
    return os.environ.get(PROFILE_ENV, "").strip().lower() == "server"
