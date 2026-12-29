"""Con el Python del paquete ya recortado: que arranque el host y que cada voz hable.

    comprobar.py <carpeta de las voces>

Si el recorte se llevó algo que hacía falta, el paquete se corta acá y no en la compu de alguien.
"""

import sys
from pathlib import Path

sys.path.insert(0, "")
import daimon_host.server  # noqa: F401
import playwright.async_api  # noqa: F401
from piper import PiperVoice

models = sorted(Path(sys.argv[1]).glob("*/*.onnx"))
assert models, "el paquete no trae ninguna voz"
for model in models:
    spoken = sum(
        len(chunk.audio_int16_bytes)
        for chunk in PiperVoice.load(model).synthesize("Hola, soy Daimon.")
    )
    assert spoken > 10_000, f"{model.parent.name} no habla"
print("voces que hablan:", len(models))
