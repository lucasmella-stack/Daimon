"""Correo: las cuentas de Gmail que Daimon puede leer, guardadas cifradas en el host.

La bóveda (`vault`) guarda el token de refresco y el secreto del cliente de OAuth.
El flujo de Google que las conecta vive aparte.
"""

from __future__ import annotations

from .vault import MailAccount, MailVault, VaultLocked

__all__ = ["MailAccount", "MailVault", "VaultLocked"]
