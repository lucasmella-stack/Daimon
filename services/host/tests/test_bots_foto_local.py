"""La foto para un bot con modelo local: quién la mira y qué se le dice al bot si no se pudo."""

from __future__ import annotations

from types import SimpleNamespace

from daimon_host.server import PHOTO_UNSEEN, _local_bot_photo_reader
from daimon_host.vision_captioner import VisionCaptionerError


class Vista:
    def __init__(self, falla: bool = False) -> None:
        self.falla = falla
        self.vistas: list[str] = []

    def caption(self, image: str) -> str:
        self.vistas.append(image)
        if self.falla:
            raise VisionCaptionerError("caído")
        return "un ficus con hojas caídas"


def _estado(ve: bool, vista: Vista | None):
    return SimpleNamespace(local=SimpleNamespace(supports_vision=ve), vision_captioner=vista)


def test_la_describe_la_vision_local() -> None:
    vista = Vista()
    dicho = _local_bot_photo_reader(_estado(False, vista))("data:image/png;base64,AAAA")  # type: ignore[arg-type]
    assert dicho is not None and "un ficus con hojas caídas" in dicho and vista.vistas == ["data:image/png;base64,AAAA"]
    assert "base64" not in dicho


def test_si_el_modelo_local_ve_no_se_describe() -> None:
    vista = Vista()
    assert _local_bot_photo_reader(_estado(True, vista))("data:image/png;base64,AAAA") is None  # type: ignore[arg-type]
    assert vista.vistas == []


def test_si_la_vision_falla_o_no_esta_el_bot_lo_dice_en_vez_de_inventar() -> None:
    assert _local_bot_photo_reader(_estado(False, Vista(falla=True)))("data:x") == PHOTO_UNSEEN  # type: ignore[arg-type]
    assert _local_bot_photo_reader(_estado(False, None))("data:x") == PHOTO_UNSEEN  # type: ignore[arg-type]
