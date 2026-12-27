"""Pone la raíz del repo en sys.path antes de colectar.

Estos tests importan `scripts.local_voice_server` / `scripts.voice_engines`, pero `scripts/`
no es un paquete instalable ni tiene `__init__.py`. Con el import mode por defecto, pytest
mete en sys.path el directorio del test (`tests/`), no la raíz — así que `pytest` a secas
reventaba al colectar con "cannot import name voice_engines from scripts".

Antes solo pasaba con `python -m pytest`, que agrega el CWD a sys.path de casualidad. Eso
hacía que la suite dependiera de CÓMO la invocabas. Acá lo fijamos para las dos formas.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
