"""Computer-use perception: the screen as structured text a non-vision model can act on.

Linux (fase 4 del acompañante): la ventana activa por AT-SPI (`linux_eyes`), con la caja
de cada control y el control señalado con la estela.

Windows-native: walks the foreground window's UI Automation tree into interactive elements
(name, type, center, ref) — the desktop analogue of the browser a11y snapshot used for the
co-pilot browser. No vision model, no GPU (the GPU stays on Daimon-R). A JPEG screenshot is
also exposed for the panel and for an optional cloud-vision brain. OmniParser / UI-TARS are
a future vision fallback for apps with no accessibility info; not needed for standard apps.

All UIA/screenshot calls are synchronous (COM); callers run them via asyncio.to_thread.
"""

from __future__ import annotations

import contextlib
import io
import sys
from typing import Any

# Control types worth offering to the brain as actionable targets.
_INTERACTIVE = {
    "ButtonControl",
    "EditControl",
    "HyperlinkControl",
    "MenuItemControl",
    "ListItemControl",
    "CheckBoxControl",
    "RadioButtonControl",
    "TabItemControl",
    "ComboBoxControl",
    "TreeItemControl",
    "SplitButtonControl",
}
_MAX_ELEMENTS = 70
_MAX_DEPTH = 14


class ComputerSession:
    """Reads the screen (UIA + screenshot); acting on it is Hablationx's job (`hablationx/`)."""

    def __init__(self) -> None:
        self._refs: dict[int, tuple[int, int]] = {}  # ref -> (x, y) click center
        self._elements: dict[int, dict[str, Any]] = {}

    def snapshot(self, point: tuple[int, int] | None = None) -> dict[str, Any]:
        """La ventana activa como controles con `ref`; en Linux, también el señalado en `point`."""
        if sys.platform == "linux":
            from . import linux_eyes

            snap = linux_eyes.snapshot(point)
            self._elements = {element["ref"]: element for element in snap.get("elements", [])}
            self._refs = {
                ref: (element["x"] + element["w"] // 2, element["y"] + element["h"] // 2)
                for ref, element in self._elements.items()
            }
            return snap
        return self._windows_snapshot()

    def _windows_snapshot(self) -> dict[str, Any]:
        """Foreground window as structured interactive elements (synchronous / COM)."""
        import uiautomation as auto

        self._refs = {}
        elements: list[dict[str, Any]] = []
        try:
            window = auto.GetForegroundControl()
        except Exception:
            window = None
        if window is None:
            return {"window": "", "elements": elements}

        try:
            top = window.GetTopLevelControl() or window
        except Exception:
            top = window
        title = ""
        with contextlib.suppress(Exception):
            title = top.Name or ""

        ref = 0

        def visit(ctrl: Any, depth: int) -> None:
            nonlocal ref
            if ref >= _MAX_ELEMENTS or depth > _MAX_DEPTH:
                return
            try:
                children = ctrl.GetChildren()
            except Exception:
                return
            for child in children:
                if ref >= _MAX_ELEMENTS:
                    return
                try:
                    rect = child.BoundingRectangle
                    ct = child.ControlTypeName
                    name = (child.Name or "").strip().replace("\n", " ")[:90]
                    w = rect.width() if rect else 0
                    h = rect.height() if rect else 0
                    onscreen = w > 0 and h > 0
                    if onscreen and (ct in _INTERACTIVE or (name and ct == "TextControl")):
                        cx = rect.left + w // 2
                        cy = rect.top + h // 2
                        self._refs[ref] = (cx, cy)
                        elements.append(
                            {
                                "ref": ref,
                                "type": ct.replace("Control", ""),
                                "name": name,
                                "x": cx,
                                "y": cy,
                            }
                        )
                        ref += 1
                    visit(child, depth + 1)
                except Exception:
                    continue

        visit(top, 0)
        self._elements = {element["ref"]: element for element in elements}
        return {"window": title, "elements": elements}

    def center_of(self, ref: int) -> tuple[int, int] | None:
        return self._refs.get(int(ref))

    def element(self, ref: int) -> dict[str, Any] | None:
        """El control `ref` del último snapshot (tipo, nombre, lugar)."""
        return self._elements.get(int(ref))

    def screenshot_jpeg(self, *, max_width: int = 1280, quality: int = 85) -> bytes:
        """A JPEG of the primary monitor (for the panel + optional cloud-vision brain).

        Quality 85, not the 55 this shipped with: at 55 the JPEG ringing lands on
        the edges of the glyphs, which is precisely what a vision model has to read
        off a UI screenshot. The width is unchanged, so this costs nothing in visual
        tokens -- only bytes.
        """
        import mss
        from PIL import Image

        with mss.mss() as sct:
            shot = sct.grab(sct.monitors[1])
        img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
        if img.width > max_width:
            ratio = max_width / img.width
            img = img.resize((max_width, int(img.height * ratio)))
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality)
        return buf.getvalue()


_singleton: ComputerSession | None = None


def get_computer() -> ComputerSession:
    global _singleton
    if _singleton is None:
        _singleton = ComputerSession()
    return _singleton
