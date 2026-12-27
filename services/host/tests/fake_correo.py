"""Un servidor IMAP y uno SMTP de mentira, en loopback y sin TLS, para probar las cuentas de correo.

Hablan el protocolo de verdad por un socket, así que lo que se prueba es lo que `imaplib` y `smtplib`
mandan y entienden. Implementan sólo lo que usa Daimon (IMAP4rev1 con MOVE, UIDPLUS y SPECIAL-USE;
SMTP con AUTH PLAIN/LOGIN), y lo implementan como lo pide el RFC: lo que no conocen lo contestan BAD.
"""

from __future__ import annotations

import base64
import contextlib
import email
import email.policy
import email.utils
import re
import socket
import socketserver
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any


@dataclass
class Mensaje:
    uid: int
    raw: bytes
    flags: set[str] = field(default_factory=set)
    fecha: datetime = field(default_factory=lambda: datetime.now(UTC))


@dataclass
class Carpeta:
    nombre: str
    atributos: tuple[str, ...] = ()
    validez: int = 1
    proximo: int = 1
    mensajes: list[Mensaje] = field(default_factory=list)

    def agregar(self, raw: bytes, flags: set[str] | None = None, fecha: datetime | None = None) -> int:
        uid = self.proximo
        self.proximo += 1
        self.mensajes.append(Mensaje(uid, raw, set(flags or ()), fecha or datetime.now(UTC)))
        return uid


class BuzonFalso:
    """El estado del servidor: carpetas, usuario y clave. Las pruebas lo arman y lo miran."""

    def __init__(
        self,
        usuario: str = "ana@example.test",
        clave: str = "clave-de-app",
        *,
        capacidades: tuple[str, ...] = ("MOVE", "UIDPLUS"),
        token: str | None = None,
    ) -> None:
        self.usuario = usuario
        self.clave = clave
        #: El access token que acepta XOAUTH2 (como Outlook). Sin él, XOAUTH2 siempre se rechaza.
        self.token = token
        self.capacidades = capacidades
        self.logins: list[str] = []
        self.comandos: list[str] = []
        self.carpetas: dict[str, Carpeta] = {}
        for nombre, atributos in (
            ("INBOX", ()),
            ("Drafts", ("\\Drafts",)),
            ("Sent", ("\\Sent",)),
            ("Trash", ("\\Trash",)),
            ("Archive", ("\\Archive",)),
            ("Junk", ("\\Junk",)),
        ):
            self.carpetas[nombre] = Carpeta(nombre, atributos)
        self.lock = threading.Lock()

    def carpeta(self, nombre: str) -> Carpeta:
        return self.carpetas["INBOX" if nombre.upper() == "INBOX" else nombre]


def _tokens(texto: bytes) -> list[Any]:
    """Átomos, cadenas entre comillas y listas entre paréntesis (anidadas)."""
    pila: list[list[Any]] = [[]]
    i = 0
    while i < len(texto):
        c = texto[i : i + 1]
        if c == b" ":
            i += 1
        elif c == b"(":
            pila.append([])
            i += 1
        elif c == b")":
            hecha = pila.pop()
            pila[-1].append(hecha)
            i += 1
        elif c == b'"':
            j = i + 1
            valor = bytearray()
            while texto[j : j + 1] != b'"':
                if texto[j : j + 1] == b"\\":
                    j += 1
                valor += texto[j : j + 1]
                j += 1
            pila[-1].append(bytes(valor).decode())
            i = j + 1
        else:
            m = re.match(rb"[^ ()]+(\[[^\]]*\](<[^>]*>)?)?", texto[i:])
            assert m
            pila[-1].append(m.group(0).decode())
            i += len(m.group(0))
    return pila[0]


def _conjunto(texto: str, maximo: int) -> set[int]:
    uids: set[int] = set()
    for parte in texto.split(","):
        if ":" in parte:
            a, b = parte.split(":")
            lo, hi = int(a), (maximo if b == "*" else int(b))
            uids.update(range(min(lo, hi), max(lo, hi) + 1))
        else:
            uids.add(maximo if parte == "*" else int(parte))
    return uids


def _fecha_imap(texto: str) -> datetime:
    return datetime.strptime(texto, "%d-%b-%Y").replace(tzinfo=UTC)


class _Imap(socketserver.StreamRequestHandler):
    server: _ServidorImap

    def _linea(self, texto: str | bytes) -> None:
        self.wfile.write((texto.encode() if isinstance(texto, str) else texto) + b"\r\n")

    def _leer_comando(self) -> bytes | None:
        """Una línea entera de comando, con su literal final ({n}) leído a mano si lo trae."""
        linea = self.rfile.readline()
        if not linea:
            return None
        linea = linea.rstrip(b"\r\n")
        m = re.search(rb"\{(\d+)\+?\}$", linea)
        if not m:
            return linea
        self._linea("+ Ready")
        literal = self.rfile.read(int(m.group(1)))
        resto = self.rfile.readline().rstrip(b"\r\n")
        self.literal = literal
        return linea[: m.start()].rstrip() + b" \x00LITERAL" + resto

    def handle(self) -> None:
        buzon = self.server.buzon
        self.seleccion: Carpeta | None = None
        self.solo_lectura = False
        self.autenticado = False
        self.literal: bytes | None = None
        self._linea("* OK [CAPABILITY IMAP4rev1] Daimon falso listo")
        while True:
            crudo = self._leer_comando()
            if crudo is None:
                return
            tag, _, resto = crudo.partition(b" ")
            nombre, _, args = resto.partition(b" ")
            comando = nombre.decode().upper()
            if comando == "UID":
                sub, _, args = args.partition(b" ")
                comando = "UID " + sub.decode().upper()
            buzon.comandos.append(comando)
            try:
                with buzon.lock:
                    seguir = self._despachar(tag.decode(), comando, args)
            except Exception as exc:  # noqa: BLE001 - un servidor de prueba contesta BAD a lo que no entiende
                self._linea(f"{tag.decode()} BAD {type(exc).__name__}")
                continue
            if not seguir:
                return

    def _despachar(self, tag: str, comando: str, args: bytes) -> bool:
        buzon = self.server.buzon
        t = _tokens(args.replace(b"\x00LITERAL", b"")) if args else []
        if comando == "CAPABILITY":
            caps = " ".join(("IMAP4rev1", "SPECIAL-USE", "AUTH=PLAIN", *buzon.capacidades))
            self._linea(f"* CAPABILITY {caps}")
        elif comando == "NOOP":
            pass
        elif comando == "LOGOUT":
            self._linea("* BYE chau")
            self._linea(f"{tag} OK LOGOUT completed")
            return False
        elif comando == "LOGIN":
            buzon.logins.append(t[0])
            if t[0] != buzon.usuario or t[1] != buzon.clave:
                self._linea(f"{tag} NO [AUTHENTICATIONFAILED] Invalid credentials")
                return True
            self.autenticado = True
        elif comando == "AUTHENTICATE":
            # XOAUTH2 como Microsoft: con un token malo, un desafío con el error; el cliente contesta vacío y NO.
            self._linea("+ ")
            usuario, token = _xoauth2(self.rfile.readline())
            buzon.logins.append(usuario)
            if t[0].upper() != "XOAUTH2" or (usuario, token) != (buzon.usuario, buzon.token):
                self._linea("+ " + base64.b64encode(b'{"status":"401"}').decode())
                self.rfile.readline()
                self._linea(f"{tag} NO AUTHENTICATE failed.")
                return True
            self.autenticado = True
        elif not self.autenticado:
            self._linea(f"{tag} NO not authenticated")
            return True
        elif comando == "LIST":
            for carpeta in buzon.carpetas.values():
                atributos = " ".join(("\\HasNoChildren", *carpeta.atributos))
                self._linea(f'* LIST ({atributos}) "/" "{carpeta.nombre}"')
        elif comando == "CREATE":
            if t[0] in buzon.carpetas:
                self._linea(f"{tag} NO [ALREADYEXISTS] ya existe")
                return True
            buzon.carpetas[t[0]] = Carpeta(t[0])
        elif comando in ("SELECT", "EXAMINE"):
            if t[0] not in buzon.carpetas and t[0].upper() != "INBOX":
                self._linea(f"{tag} NO [NONEXISTENT] no existe")
                return True
            self.seleccion = buzon.carpeta(t[0])
            self.solo_lectura = comando == "EXAMINE"
            self._linea(f"* {len(self.seleccion.mensajes)} EXISTS")
            self._linea("* 0 RECENT")
            self._linea(f"* OK [UIDVALIDITY {self.seleccion.validez}] validez")
            self._linea(f"* OK [UIDNEXT {self.seleccion.proximo}] proximo")
            self._linea("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)")
            modo = "READ-ONLY" if self.solo_lectura else "READ-WRITE"
            self._linea(f"{tag} OK [{modo}] {comando} completed")
            return True
        elif comando == "APPEND":
            carpeta = buzon.carpeta(t[0])
            flags = {f for f in t[1]} if len(t) > 1 and isinstance(t[1], list) else set()
            uid = carpeta.agregar(self.literal or b"", flags)
            self.literal = None
            appenduid = f"[APPENDUID {carpeta.validez} {uid}] " if "UIDPLUS" in buzon.capacidades else ""
            self._linea(f"{tag} OK {appenduid}APPEND completed")
            return True
        elif comando.startswith("UID "):
            return self._uid(tag, comando[4:], t)
        else:
            self._linea(f"{tag} BAD comando desconocido")
            return True
        self._linea(f"{tag} OK {comando} completed")
        return True

    def _uid(self, tag: str, sub: str, t: list[Any]) -> bool:
        buzon = self.server.buzon
        carpeta = self.seleccion
        if carpeta is None:
            self._linea(f"{tag} BAD no hay carpeta elegida")
            return True
        maximo = max((m.uid for m in carpeta.mensajes), default=0)
        if sub == "SEARCH":
            criterios = list(t)
            if criterios and str(criterios[0]).upper() == "CHARSET":
                criterios = criterios[2:]
            if self.literal is not None:
                criterios.append(self.literal.decode("utf-8"))
                self.literal = None
            hallados = [m.uid for m in carpeta.mensajes if _cumple(m, criterios, maximo)]
            self._linea("* SEARCH" + "".join(f" {u}" for u in hallados))
        elif sub == "FETCH":
            uids = _conjunto(t[0], maximo)
            items = [str(x).upper() for x in (t[1] if isinstance(t[1], list) else [t[1]])]
            for pos, m in enumerate(carpeta.mensajes, start=1):
                if m.uid not in uids:
                    continue
                partes: list[bytes] = [f"UID {m.uid}".encode()]
                cuerpo: bytes | None = None
                for item in items:
                    if item == "FLAGS":
                        partes.append(f"FLAGS ({' '.join(sorted(m.flags))})".encode())
                    elif item == "RFC822.SIZE":
                        partes.append(f"RFC822.SIZE {len(m.raw)}".encode())
                    elif item in ("BODY.PEEK[]", "BODY[]"):
                        cuerpo = m.raw
                        clave = b"BODY[]"
                        if item == "BODY[]" and not self.solo_lectura:
                            m.flags.add("\\Seen")
                    elif item == "BODY.PEEK[HEADER]":
                        cuerpo = m.raw.split(b"\r\n\r\n", 1)[0] + b"\r\n\r\n"
                        clave = b"BODY[HEADER]"
                if cuerpo is not None:
                    self.wfile.write(
                        f"* {pos} FETCH (".encode()
                        + b" ".join(partes)
                        + b" "
                        + clave
                        + f" {{{len(cuerpo)}}}\r\n".encode()
                        + cuerpo
                        + b")\r\n"
                    )
                else:
                    self._linea(f"* {pos} FETCH (".encode() + b" ".join(partes) + b")")
        elif sub == "STORE":
            if self.solo_lectura:
                self._linea(f"{tag} NO solo lectura")
                return True
            uids = _conjunto(t[0], maximo)
            modo = str(t[1]).upper()
            flags = set(t[2]) if isinstance(t[2], list) else {t[2]}
            for m in carpeta.mensajes:
                if m.uid in uids:
                    if modo.startswith("+"):
                        m.flags |= flags
                    elif modo.startswith("-"):
                        m.flags -= flags
                    else:
                        m.flags = set(flags)
        elif sub in ("MOVE", "COPY"):
            if sub == "MOVE" and "MOVE" not in buzon.capacidades:
                self._linea(f"{tag} BAD sin MOVE")
                return True
            uids = _conjunto(t[0], maximo)
            destino = buzon.carpeta(t[1])
            origenes, nuevos = [], []
            for m in list(carpeta.mensajes):
                if m.uid in uids:
                    origenes.append(m.uid)
                    nuevos.append(destino.agregar(m.raw, set(m.flags), m.fecha))
                    if sub == "MOVE":
                        carpeta.mensajes.remove(m)
            if origenes and "UIDPLUS" in buzon.capacidades:
                codigo = f"[COPYUID {destino.validez} {','.join(map(str, origenes))} {','.join(map(str, nuevos))}] "
            else:
                codigo = ""
            self._linea(f"{tag} OK {codigo}{sub} completed")
            return True
        elif sub == "EXPUNGE":
            if "UIDPLUS" not in buzon.capacidades:
                self._linea(f"{tag} BAD sin UIDPLUS")
                return True
            uids = _conjunto(t[0], maximo)
            for m in list(carpeta.mensajes):
                if m.uid in uids and "\\Deleted" in m.flags:
                    carpeta.mensajes.remove(m)
        else:
            self._linea(f"{tag} BAD UID {sub} desconocido")
            return True
        self._linea(f"{tag} OK UID {sub} completed")
        return True


def _cabecera(m: Mensaje, nombre: str) -> str:
    # Como un servidor de verdad: las cabeceras se comparan decodificadas (RFC 2047).
    return str(email.message_from_bytes(m.raw, policy=email.policy.default).get(nombre, ""))


def _texto_completo(m: Mensaje) -> str:
    return m.raw.decode("utf-8", "replace")


def _cumple(m: Mensaje, criterios: list[Any], maximo: int) -> bool:
    """Todas las condiciones (AND), con OR y NOT como en el RFC 3501."""
    pendientes = list(criterios)

    def una() -> bool:
        clave = pendientes.pop(0)
        if isinstance(clave, list):
            sub = list(clave)
            return all(_cumple(m, sub, maximo) for _ in [0])
        k = str(clave).upper()
        if k == "ALL":
            return True
        if k == "OR":
            a, b = una(), una()
            return a or b
        if k == "NOT":
            return not una()
        if k in ("SEEN", "UNSEEN", "FLAGGED", "UNFLAGGED", "DELETED", "UNDELETED", "DRAFT"):
            flag = {"SEEN": "\\Seen", "FLAGGED": "\\Flagged", "DELETED": "\\Deleted", "DRAFT": "\\Draft"}
            if k.startswith("UN"):
                return flag[k[2:]] not in m.flags
            return flag[k] in m.flags
        if k in ("FROM", "TO", "CC", "SUBJECT"):
            valor = str(pendientes.pop(0)).lower()
            return valor in _cabecera(m, k.capitalize()).lower()
        if k in ("TEXT", "BODY"):
            valor = str(pendientes.pop(0)).lower()
            return valor in _texto_completo(m).lower()
        if k == "HEADER":
            nombre, valor = str(pendientes.pop(0)), str(pendientes.pop(0)).lower()
            return valor in _cabecera(m, nombre).lower()
        if k in ("SINCE", "BEFORE"):
            dia = _fecha_imap(str(pendientes.pop(0)))
            fecha = m.fecha.replace(hour=0, minute=0, second=0, microsecond=0)
            return fecha >= dia if k == "SINCE" else fecha < dia
        if k == "UID":
            return m.uid in _conjunto(str(pendientes.pop(0)), maximo)
        raise ValueError(f"criterio desconocido {k}")

    resultado = True
    while pendientes:
        resultado = una() and resultado
    return resultado


def _xoauth2(linea: bytes) -> tuple[str, str]:
    """(usuario, token) de una respuesta XOAUTH2 en base64: `user=…\x01auth=Bearer …\x01\x01`."""
    campos = dict(
        parte.split("=", 1) for parte in base64.b64decode(linea.strip()).decode().split("\x01") if "=" in parte
    )
    return campos.get("user", ""), campos.get("auth", "").removeprefix("Bearer ")


class _ServidorImap(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, buzon: BuzonFalso) -> None:
        super().__init__(("127.0.0.1", 0), _Imap)
        self.buzon = buzon


@dataclass
class Enviado:
    remitente: str
    destinatarios: list[str]
    datos: bytes


class _Smtp(socketserver.StreamRequestHandler):
    server: _ServidorSmtp

    def _linea(self, texto: str) -> None:
        self.wfile.write(texto.encode() + b"\r\n")

    def handle(self) -> None:
        cfg = self.server
        self._linea("220 smtp falso listo")
        autenticado = False
        remitente, destinatarios = "", []
        while True:
            linea = self.rfile.readline()
            if not linea:
                return
            texto = linea.decode().rstrip("\r\n")
            verbo = texto.split(" ", 1)[0].upper()
            if verbo in ("EHLO", "HELO"):
                self._linea("250-smtp falso")
                if cfg.ofrecer_starttls:
                    self._linea("250-STARTTLS")
                self._linea("250 AUTH PLAIN LOGIN")
            elif verbo == "STARTTLS":
                # Un servidor (o alguien en el medio) que anuncia STARTTLS y después no lo hace.
                self._linea("454 4.7.0 TLS not available")
            elif verbo == "AUTH" and texto.split(" ")[1].upper() == "XOAUTH2":
                usuario, token = _xoauth2(texto.split(" ")[2].encode())
                cfg.logins.append(usuario)
                if (usuario, token) == (cfg.usuario, cfg.token):
                    autenticado = True
                    self._linea("235 2.7.0 Authentication successful")
                else:
                    self._linea("334 " + base64.b64encode(b'{"status":"401"}').decode())
                    self.rfile.readline()
                    self._linea("535 5.7.3 Authentication unsuccessful")
            elif verbo == "AUTH":
                partes = texto.split(" ")
                if partes[1].upper() == "PLAIN":
                    crudo = partes[2] if len(partes) > 2 else ""
                    if not crudo:
                        self._linea("334 ")
                        crudo = self.rfile.readline().decode().strip()
                    _, usuario, clave = base64.b64decode(crudo).decode().split("\x00")
                else:
                    self._linea("334 VXNlcm5hbWU6")
                    usuario = base64.b64decode(self.rfile.readline().strip()).decode()
                    self._linea("334 UGFzc3dvcmQ6")
                    clave = base64.b64decode(self.rfile.readline().strip()).decode()
                cfg.logins.append(usuario)
                if (usuario, clave) == (cfg.usuario, cfg.clave):
                    autenticado = True
                    self._linea("235 2.7.0 Authentication successful")
                else:
                    self._linea("535 5.7.8 Authentication credentials invalid")
            elif verbo == "MAIL":
                if not autenticado:
                    self._linea("530 5.7.0 Authentication required")
                    continue
                remitente = re.search(r"<(.*)>", texto).group(1)  # type: ignore[union-attr]
                destinatarios = []
                self._linea("250 OK")
            elif verbo == "RCPT":
                destino = re.search(r"<(.*)>", texto).group(1)  # type: ignore[union-attr]
                if destino in cfg.rechazar:
                    self._linea("550 5.1.1 no existe")
                    continue
                destinatarios.append(destino)
                self._linea("250 OK")
            elif verbo == "DATA":
                self._linea("354 dale")
                datos = bytearray()
                while True:
                    renglon = self.rfile.readline()
                    if renglon in (b".\r\n", b".\n"):
                        break
                    datos += renglon[1:] if renglon.startswith(b"..") else renglon
                if cfg.cortar_en_data:
                    return
                cfg.enviados.append(Enviado(remitente, destinatarios, bytes(datos)))
                self._linea("250 2.0.0 Ok: queued")
            elif verbo == "RSET":
                remitente, destinatarios = "", []
                self._linea("250 OK")
            elif verbo == "NOOP":
                self._linea("250 OK")
            elif verbo == "QUIT":
                self._linea("221 chau")
                return
            else:
                self._linea("502 no implementado")


class _ServidorSmtp(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, usuario: str, clave: str, token: str | None = None) -> None:
        super().__init__(("127.0.0.1", 0), _Smtp)
        self.usuario = usuario
        self.clave = clave
        self.token = token
        self.logins: list[str] = []
        self.enviados: list[Enviado] = []
        self.rechazar: set[str] = set()
        self.ofrecer_starttls = False
        self.cortar_en_data = False


@contextlib.contextmanager
def servidores(buzon: BuzonFalso | None = None, *, usuario_smtp: str | None = None):
    """Levanta los dos en puertos libres de loopback y los apaga al salir."""
    buzon = buzon or BuzonFalso()
    imap = _ServidorImap(buzon)
    smtp = _ServidorSmtp(usuario_smtp or buzon.usuario, buzon.clave, buzon.token)
    hilos = [threading.Thread(target=s.serve_forever, daemon=True) for s in (imap, smtp)]
    for hilo in hilos:
        hilo.start()
    try:
        yield buzon, imap.server_address[1], smtp
    finally:
        for s in (imap, smtp):
            s.shutdown()
            s.server_close()


def puerto_cerrado() -> int:
    """Un puerto de loopback donde no escucha nadie."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def correo(
    remitente: str,
    para: str,
    asunto: str,
    cuerpo: str,
    *,
    message_id: str | None = None,
    references: str | None = None,
    in_reply_to: str | None = None,
    fecha: datetime | None = None,
) -> bytes:
    """Un correo simple en bytes, con fin de línea CRLF como los de un servidor de verdad."""
    from email.message import EmailMessage

    m = EmailMessage()
    m["From"] = remitente
    m["To"] = para
    m["Subject"] = asunto
    m["Date"] = email.utils.format_datetime(fecha or datetime.now(UTC))
    m["Message-ID"] = message_id or email.utils.make_msgid(domain="example.test")
    if references:
        m["References"] = references
    if in_reply_to:
        m["In-Reply-To"] = in_reply_to
    m.set_content(cuerpo)
    return m.as_bytes(policy=email.policy.SMTP)
