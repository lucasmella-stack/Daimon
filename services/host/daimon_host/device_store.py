"""Registered push device tokens, persisted as JSON under the runtime dir.

A device (the Android app) registers its FCM token here; `push_sender.py`
reads the list to fan a notification out to every device. Append-only in
practice but deduped by token, and small (a personal tool has one or two
devices), so a plain JSON file is enough — no database.
"""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass
from pathlib import Path

from .json_store import read_json, write_json
from .paths import data_dir


@dataclass(frozen=True)
class Device:
    """One registered push target."""

    token: str
    platform: str = "android"
    label: str = ""


def _default_path() -> Path:
    override = os.environ.get("DAIMON_DEVICES_PATH")
    return Path(override) if override else data_dir() / "devices.json"


class DeviceStore:
    """JSON-backed set of push device tokens, deduped by token."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path or _default_path()

    def _read(self) -> list[Device]:
        raw = read_json(self._path, [])
        if not isinstance(raw, list):
            return []
        devices: list[Device] = []
        for item in raw:
            if isinstance(item, dict) and isinstance(item.get("token"), str):
                devices.append(
                    Device(
                        token=item["token"],
                        platform=str(item.get("platform", "android")),
                        label=str(item.get("label", "")),
                    )
                )
        return devices

    def _write(self, devices: list[Device]) -> None:
        write_json(self._path, [asdict(d) for d in devices])

    def list(self) -> list[Device]:
        """All registered devices."""
        return self._read()

    def tokens(self) -> list[str]:
        """Just the tokens, for the push sender."""
        return [d.token for d in self._read()]

    def register(self, device: Device) -> bool:
        """Add (or update the label/platform of) a device. Idempotent on token.

        Returns True when a new token was added, False when it already existed.
        """
        devices = self._read()
        for i, existing in enumerate(devices):
            if existing.token == device.token:
                devices[i] = device  # refresh platform/label
                self._write(devices)
                return False
        devices.append(device)
        self._write(devices)
        return True

    def unregister(self, token: str) -> bool:
        """Remove a device by token. Returns True if one was removed."""
        devices = self._read()
        remaining = [d for d in devices if d.token != token]
        if len(remaining) == len(devices):
            return False
        self._write(remaining)
        return True
