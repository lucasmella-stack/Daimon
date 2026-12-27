#!/usr/bin/env python3
"""Retira del sistema el permiso de pantalla que Daimon tenía guardado.

El portal anota cada permiso "hasta que se revoque" en su almacén, con el token
como clave. Borrar sólo el archivo de Daimon dejaba esa anotación viva: quien
tuviera una copia del token podía seguir pidiendo la pantalla sin diálogo.

Uso: screen_forget.py <archivo_token>
Códigos: 0 retirado, o no había nada que retirar · 4 no se pudo.
El motivo, en una línea, va por stderr. El token nunca se imprime.
"""
import sys

from gi.repository import Gio, GLib

STORE = (
    "org.freedesktop.impl.portal.PermissionStore",
    "/org/freedesktop/impl/portal/PermissionStore",
    "org.freedesktop.impl.portal.PermissionStore",
)
TABLE = "screencast"
WAIT_MS = 10_000

if len(sys.argv) < 2:
    print("falta el archivo del token", file=sys.stderr)
    sys.exit(4)

try:
    with open(sys.argv[1], encoding="utf-8") as handle:
        token = handle.read().strip()
except OSError:
    token = ""
if not token:
    sys.exit(0)

try:
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    bus.call_sync(*STORE, "Delete", GLib.Variant("(ss)", (TABLE, token)), None, 0, WAIT_MS, None)
except GLib.Error as exc:
    # Que el sistema ya no lo tenga anotado es lo que se buscaba.
    if "NotFound" in (Gio.DBusError.get_remote_error(exc) or ""):
        sys.exit(0)
    print((exc.message or "el almacén de permisos no contestó").replace(token, "…"), file=sys.stderr)
    sys.exit(4)
