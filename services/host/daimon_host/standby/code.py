"""`python -m daimon_host.standby.code`: el código para enlazar una PC con este servidor. Quien lo canjea es el dueño."""

from __future__ import annotations

from ..phone.store import PhoneStore
from .routes import server_code

if __name__ == "__main__":
    print(server_code(PhoneStore(), owner=True)["qr"])
