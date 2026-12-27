import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  connectMail,
  disconnectMail,
  fetchMailStatus,
  MAIL_HOST_OUTDATED,
  MailError,
  MailNotAvailable,
  resetMail,
  saveMailClient,
  type MailAccount,
  type MailStatus,
} from "../../app/mailApi";
import { mailBrandName } from "@daimon/core";
import { IconMailPlus } from "@tabler/icons-react";

import { EngineRow, EngineTiles, type EngineDot } from "../stack/EngineTiles";
import { ImapAccounts } from "./ImapAccounts";
import { MailProviderLogo } from "./MailProviderLogo";
import { imapTileState, useImapStatus } from "./useImapStatus";
import { Button, FOCUS_RING } from "../ui/panel";
import { HelpHint } from "../ui/HelpHint";

/** Mientras espera a Google, relee el estado cada 3 s, y se corta a los 5 min. */
const SONDEO_MS = 3_000;
const ESPERA_MAX_MS = 5 * 60_000;
/** Bandera de "ya se avisó" del modelo de nube: se avisa una sola vez. */
const AVISO_NUBE_KEY = "daimon.correo.avisoNube";
/** Direcciones que se muestran para copiar: la app de escritorio no abre enlaces externos. */
const CONSOLA_GOOGLE = "https://console.cloud.google.com/";
const PERMISOS_GOOGLE = "https://myaccount.google.com/permissions";
/** Todo id de cliente de OAuth termina así; un id cortado no lo tiene y Google lo rechaza. */
const SUFIJO_CLIENTE = ".apps.googleusercontent.com";
const ID_INCOMPLETO =
  "El id del cliente tiene que ser el valor entero, el que termina en .apps.googleusercontent.com. Copialo completo de la consola de Google.";
/** Lo que se muestra mientras se espera a Google, según se haya abierto o no el navegador. */
const AVISO_ABIERTO =
  "Si no ves la ventana, se abrió en tu navegador predeterminado. También podés copiar esta dirección y abrirla en el navegador donde tengas tu cuenta.";
const AVISO_NO_ABIERTO =
  "No pude abrir el navegador desde Daimon. Copiá este enlace y abrilo en el tuyo; cuando autorices, esta pantalla se actualiza sola.";

/** Lo mismo que valida el host: el id entero, con algo antes del sufijo. */
function idCompleto(id: string): boolean {
  return id.endsWith(SUFIJO_CLIENTE) && id.length > SUFIJO_CLIENTE.length;
}

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/** Sólo se muestra lo que dice el host o un respaldo de este cliente; cualquier otra falla usa el respaldo. */
function textOf(cause: unknown, fallback: string): string {
  return cause instanceof MailError && cause.message ? cause.message : fallback;
}

/**
 * Cuenta, estado y cuándo se conectó: si cualquiera cambia, Google la aceptó de
 * nuevo (también cuando una cuenta ya estaba `ok` y se vuelve a autorizar).
 */
function claveDe(cuenta: MailAccount): string {
  return `${cuenta.email}|${cuenta.status}|${cuenta.connected_at}`;
}

/** Si el aviso ya se mostró. Sin almacenamiento, vuelve la próxima vez (es más seguro que callarlo). */
function avisoNubeVisto(): boolean {
  try {
    return window.localStorage.getItem(AVISO_NUBE_KEY) === "1";
  } catch {
    return false;
  }
}

function marcarAvisoNubeVisto(): void {
  try {
    window.localStorage.setItem(AVISO_NUBE_KEY, "1");
  } catch {
    // Sin almacenamiento el aviso puede repetirse; no rompe nada.
  }
}

/** Una pregunta inline que reemplaza al botón: nada se hace sin un segundo clic. */
function Pregunta({
  texto,
  detalle,
  confirmar,
  onConfirm,
  onCancel,
  disabled,
}: {
  texto: string;
  detalle?: string;
  confirmar: string;
  onConfirm: () => void;
  onCancel: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-ink-muted">{texto}</span>
      {detalle && <p className="w-full text-xs text-ink-muted">{detalle}</p>}
      <Button variant="danger" onClick={onConfirm} disabled={disabled}>
        {confirmar}
      </Button>
      <Button variant="ghost" onClick={onCancel} disabled={disabled}>
        Cancelar
      </Button>
    </div>
  );
}

/**
 * Correo: el cliente de Google, las cuentas de Gmail y conectar o quitar una.
 *
 * Vive en Conexiones. Lo que el host guarda se relee al abrir, al volver el
 * foco a la ventana y, mientras se espera a Google, cada 3 s. El secreto del
 * cliente se escribe una vez y nunca vuelve a la pantalla.
 */
export function MailSection({
  defaultOpen = false,
}: { defaultOpen?: boolean } = {}) {
  /** La cajita abierta: Gmail u «Otra cuenta» (IMAP). */
  const [open, setOpen] = useState<string | null>(defaultOpen ? "gmail" : null);
  const [quitada, setQuitada] = useState<string | null>(null);
  const imap = useImapStatus();
  const [status, setStatus] = useState<MailStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [editingClient, setEditingClient] = useState(false);
  const [esperando, setEsperando] = useState(false);
  const [enlace, setEnlace] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [sinRevocar, setSinRevocar] = useState<string | null>(null);
  const [preguntaQuitar, setPreguntaQuitar] = useState<string | null>(null);
  const [preguntaReset, setPreguntaReset] = useState(false);
  const [avisoNube, setAvisoNube] = useState(false);
  /** El host no tiene el correo (módulo apagado o host viejo): se muestra el aviso y no los formularios. */
  const [sinCorreo, setSinCorreo] = useState(false);
  /** Las cuentas que había al empezar a esperar: una que no esté acá es la nueva. */
  const espera = useRef<Set<string> | null>(null);
  const vivo = useRef(true);
  /** Número de la última lectura pedida: una respuesta vieja que llega tarde no pisa la nueva. */
  const pedidos = useRef(0);

  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  const leer = useCallback(async () => {
    const numero = ++pedidos.current;
    try {
      const next = await fetchMailStatus();
      if (!vivo.current || numero !== pedidos.current) return;
      setStatus(next);
      setError(null);
      setSinCorreo(false);
      const antes = espera.current;
      if (
        antes &&
        soloGmail(next.accounts).some((cuenta) => !antes.has(claveDe(cuenta)))
      ) {
        espera.current = null;
        setEsperando(false);
        setEnlace(null);
        // La tarjeta ya muestra la cuenta: el aviso de la espera se va sin reemplazo.
        setAviso(null);
        if (!avisoNubeVisto()) {
          marcarAvisoNubeVisto();
          setAvisoNube(true);
        }
      }
    } catch (cause) {
      if (!vivo.current || numero !== pedidos.current) return;
      if (cause instanceof MailNotAvailable) {
        setSinCorreo(true);
        setError(null);
        return;
      }
      setError(textOf(cause, "No se pudo leer el correo"));
    }
  }, []);

  // Al abrir y al volver el foco: la cuenta que se conectó en el navegador aparece sola.
  useEffect(() => {
    void leer();
    const alVolverElFoco = () => void leer();
    window.addEventListener("focus", alVolverElFoco);
    return () => window.removeEventListener("focus", alVolverElFoco);
  }, [leer]);

  // Mientras se espera a Google, sondeo cada 3 s con tope de 5 min.
  useEffect(() => {
    if (!esperando) return;
    const sondeo = window.setInterval(() => void leer(), SONDEO_MS);
    const tope = window.setTimeout(() => {
      espera.current = null;
      setEsperando(false);
      setEnlace(null);
      setAviso(
        "Se cortó la espera. Si ya autorizaste en Google, tocá Conectar otra vez.",
      );
    }, ESPERA_MAX_MS);
    return () => {
      window.clearInterval(sondeo);
      window.clearTimeout(tope);
    };
  }, [esperando, leer]);

  const ocupado = busy !== null;
  const bloqueado = status?.locked === true;
  const tieneCliente = status !== null && !bloqueado && !!status.client_id;
  // Las cuentas IMAP también vienen en el estado (para los selectores de los bots): acá van en su cajita.
  const cuentas =
    status !== null && !bloqueado ? soloGmail(status.accounts) : [];
  const mostrarFormulario =
    status !== null && !bloqueado && (!tieneCliente || editingClient);

  async function guardarCliente(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const id = clientId.trim();
    if (!idCompleto(id)) {
      setError(ID_INCOMPLETO);
      return;
    }
    const clave = secret;
    // El secreto no se queda en pantalla: el campo se vacía antes de pedir nada.
    setSecret("");
    setBusy("cliente");
    setError(null);
    try {
      await saveMailClient(id, clave);
      setClientId("");
      setEditingClient(false);
      await leer();
    } catch (cause) {
      setError(textOf(cause, "No se pudo guardar el cliente de Google"));
    } finally {
      setBusy(null);
    }
  }

  async function conectar() {
    setBusy("conectar");
    setError(null);
    setAviso(null);
    setEnlace(null);
    try {
      const res = await connectMail();
      espera.current = new Set(soloGmail(status?.accounts ?? []).map(claveDe));
      setEsperando(true);
      // Siempre se muestra el enlace: "se abrió" no garantiza que la persona vea la ventana.
      setEnlace(res.auth_url);
      setAviso(res.opened ? AVISO_ABIERTO : AVISO_NO_ABIERTO);
    } catch (cause) {
      setError(textOf(cause, "No se pudo empezar la conexión con Gmail"));
    } finally {
      setBusy(null);
    }
  }

  async function desconectar(email: string) {
    setPreguntaQuitar(null);
    setBusy(`quitar:${email}`);
    setError(null);
    setAviso(null);
    setSinRevocar(null);
    try {
      const { revoked } = await disconnectMail(email);
      if (!revoked) setSinRevocar(email);
      await leer();
    } catch (cause) {
      setError(textOf(cause, "No se pudo desconectar la cuenta"));
    } finally {
      setBusy(null);
    }
  }

  async function empezarDeNuevo() {
    setPreguntaReset(false);
    setBusy("reset");
    setError(null);
    setAviso(null);
    setSinRevocar(null);
    try {
      await resetMail();
      setClientId("");
      setSecret("");
      setEditingClient(false);
      setEnlace(null);
      espera.current = null;
      setEsperando(false);
      await leer();
    } catch (cause) {
      setError(textOf(cause, "No se pudo empezar de nuevo"));
    } finally {
      setBusy(null);
    }
  }

  const [estado, punto] = estadoDeLaCajita({
    sinCorreo,
    status,
    error,
    bloqueado,
    tieneCliente,
    cuentas,
  });
  const [estadoOtra, puntoOtra] = imapTileState(imap.status, imap.failed);
  // Gmail y las demás cuentas (IMAP), una al lado de la otra; adentro va la que esté abierta.
  const cajita = (contenido: ReactNode) => (
    <EngineTiles
      label="Correo"
      tiles={[
        {
          id: "gmail",
          name: "Gmail",
          logo: <MailProviderLogo email="" provider="gmail" size={18} />,
          // Con una sola cuenta, su dirección: es lo que se quiere ver.
          status:
            cuentas.length === 1 && cuentas[0]?.status === "ok" && !error
              ? cuentas[0].email
              : estado,
          dot: punto,
          quiet: estado === "sin configurar",
          hint: "Conectá tu Gmail para que los bots puedan leerlo y proponerte correos. Nada se manda sin que lo apruebes. El cliente de Google queda guardado en esta compu y el secreto no se vuelve a mostrar. Si Google deja de aceptar una cuenta, los bots no pueden leerla hasta que la reconectes.",
        },
        // Cada cuenta conectada (Outlook, iCloud…) en su propia cajita, con su logo y su dirección.
        ...(imap.status && !imap.status.locked ? imap.status.accounts : []).map(
          (cuenta) => ({
            id: `cuenta:${cuenta.email}`,
            name: mailBrandName(cuenta.email, cuenta.provider),
            logo: (
              <MailProviderLogo
                email={cuenta.email}
                provider={cuenta.provider}
                size={18}
              />
            ),
            status: cuenta.email,
            dot: (cuenta.status === "ok" ? "en uso" : "problema") as EngineDot,
          }),
        ),
        {
          id: "imap",
          name: "Otra cuenta",
          logo: (
            <IconMailPlus
              aria-hidden
              size={18}
              className="shrink-0 text-ink-soft"
            />
          ),
          status: estadoOtra,
          dot: puntoOtra,
          hint: "iCloud, Yahoo, Fastmail, Zoho, tu dominio… Se conecta con una contraseña de aplicación, no la de siempre. Outlook, Hotmail y Live entran con tu cuenta de Microsoft, sin contraseña de aplicación. Después se la asignás a un bot desde su charla, como una de Gmail.",
        },
      ]}
      selected={open}
      onSelect={(id) => {
        setQuitada(null);
        setOpen((abierta) => (abierta === id ? null : id));
      }}
      add={{ what: "una cuenta de correo", open: () => setOpen("imap") }}
    >
      {open?.startsWith("cuenta:") && imap.status ? (
        <ImapAccounts
          status={imap.status}
          reload={imap.reload}
          key={open}
          only={open.slice("cuenta:".length)}
          onRemoved={(text) => {
            setQuitada(text);
            setOpen("imap");
          }}
        />
      ) : open === "imap" ? (
        imap.status ? (
          <ImapAccounts
            status={imap.status}
            reload={imap.reload}
            key="imap"
            notice={quitada}
          />
        ) : (
          <p className="px-4 py-3 text-xs text-ink-muted">
            {imap.failed
              ? "Este host todavía no conecta otras cuentas: actualizá y reiniciá Daimon."
              : "Leyendo las cuentas…"}
          </p>
        )
      ) : (
        contenido
      )}
    </EngineTiles>
  );

  if (sinCorreo)
    return cajita(
      <p className="px-4 py-3 text-sm text-ink-muted">{MAIL_HOST_OUTDATED}</p>,
    );

  return cajita(
    <>
      {status === null && error === null && (
        <p className="px-4 py-3 text-xs text-ink-muted">Leyendo el correo…</p>
      )}

      {error && (
        <p role="alert" className="px-4 py-3 text-xs text-red-400">
          {error}
        </p>
      )}

      {bloqueado && (
        <div className="space-y-3 px-4 py-3">
          <p className="text-sm text-ink">
            Las cuentas guardadas no se pueden leer desde esta compu.
          </p>
          <p className="text-xs text-ink-muted">
            Empezar de nuevo borra el cliente de Google y las cuentas guardadas.
            Después hay que volver a conectarlas.
          </p>
          {preguntaReset ? (
            <Pregunta
              texto="¿Borrar todo lo de correo de esta compu?"
              detalle={`Los permisos siguen en Google: si querés quitarlos, hacelo en ${PERMISOS_GOOGLE}.`}
              confirmar="Sí, borrar"
              onConfirm={() => void empezarDeNuevo()}
              onCancel={() => setPreguntaReset(false)}
              disabled={ocupado}
            />
          ) : (
            <div>
              <Button onClick={() => setPreguntaReset(true)} disabled={ocupado}>
                Empezar de nuevo
              </Button>
            </div>
          )}
        </div>
      )}

      {mostrarFormulario && (
        <div className="space-y-3 px-4 py-3">
          {!tieneCliente && (
            <>
              <ol className="list-decimal space-y-1 pl-5 text-xs text-ink-muted">
                <li>
                  Creá un proyecto en Google Cloud, en la dirección de abajo.
                </li>
                <li>Habilitá la Gmail API en ese proyecto.</li>
                <li>
                  En “Google Auth Platform”, configurá la app con el tipo de
                  usuario “Usuarios externos”, y en “Público” agregá tu propia
                  dirección como usuario de prueba.
                </li>
                <li>
                  En “Clientes”, creá un cliente de tipo “App de escritorio” y
                  pegá acá el id completo y el secreto. El secreto se puede
                  descargar como JSON: borrá ese archivo después.
                </li>
              </ol>
              <p className="text-xs text-ink-muted">
                En modo de prueba, Google pide volver a conectar cada 7 días.
                Publicar la app pide completar más datos en su página de marca.
                Si Google muestra una advertencia, elegí “Continuar”.
              </p>
            </>
          )}
          {!tieneCliente && (
            <input
              readOnly
              aria-label="Dirección de Google Cloud"
              value={CONSOLA_GOOGLE}
              onFocus={(evento) => evento.currentTarget.select()}
              className={INPUT}
            />
          )}
          <form
            onSubmit={(evento) => void guardarCliente(evento)}
            className="space-y-2"
          >
            <input
              aria-label="Id del cliente"
              placeholder="Id del cliente"
              value={clientId}
              onChange={(evento) => setClientId(evento.target.value)}
              className={INPUT}
            />
            <input
              aria-label="Secreto del cliente"
              type="password"
              autoComplete="off"
              placeholder="Secreto del cliente"
              value={secret}
              onChange={(evento) => setSecret(evento.target.value)}
              className={INPUT}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                disabled={ocupado || !clientId.trim() || !secret}
              >
                Guardar cliente
              </Button>
              {editingClient && (
                <Button
                  variant="ghost"
                  onClick={() => setEditingClient(false)}
                  disabled={ocupado}
                >
                  Cancelar
                </Button>
              )}
            </div>
          </form>
        </div>
      )}

      {tieneCliente && (
        <EngineRow
          title="Cliente de Google"
        >
          {!editingClient && (
            <Button onClick={() => setEditingClient(true)} disabled={ocupado}>
              Cambiar
            </Button>
          )}
        </EngineRow>
      )}

      {tieneCliente &&
        cuentas.map((cuenta) => (
          <EngineRow
            key={cuenta.email}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <MailProviderLogo email={cuenta.email} provider="gmail" />
                <span className="truncate">{cuenta.email}</span>
              </span>
            }
          >
            {preguntaQuitar === cuenta.email ? (
              <Pregunta
                texto="¿Quitar esta cuenta?"
                confirmar="Sí, desconectar"
                onConfirm={() => void desconectar(cuenta.email)}
                onCancel={() => setPreguntaQuitar(null)}
                disabled={ocupado}
              />
            ) : (
              <>
                {cuenta.status === "reconnect" && (
                  <Button
                    variant="primary"
                    onClick={() => void conectar()}
                    disabled={ocupado}
                  >
                    Reconectar
                  </Button>
                )}
                <Button
                  variant="ghost"
                  onClick={() => setPreguntaQuitar(cuenta.email)}
                  disabled={ocupado}
                >
                  Desconectar
                </Button>
              </>
            )}
          </EngineRow>
        ))}

      {tieneCliente && (
        <div className="space-y-2 px-4 py-3">
          {esperando ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1.5 text-xs text-ink-muted">
                Esperando a Google…
                {/* Dónde buscar la ventana va en el «?», no escrito debajo. */}
                {aviso === AVISO_ABIERTO && (
                  <HelpHint label="Esperando a Google">{AVISO_ABIERTO}</HelpHint>
                )}
              </span>
              {/* Vuelve a pedir la conexión: el navegador predeterminado del sistema, y el enlace se actualiza. */}
              <Button
                variant="primary"
                onClick={() => void conectar()}
                disabled={ocupado}
              >
                Abrir en el navegador
              </Button>
            </div>
          ) : (
            <div>
              {/* Con una cuenta ya conectada, sumar otra es lo raro: botón discreto. */}
              <Button
                variant={cuentas.length ? "ghost" : "primary"}
                onClick={() => void conectar()}
                disabled={ocupado}
              >
                {cuentas.length ? "Agregar otra cuenta" : "Conectar Gmail"}
              </Button>
            </div>
          )}
          {aviso && aviso !== AVISO_ABIERTO && (
            <p aria-live="polite" className="text-xs text-ink-muted">
              {aviso}
            </p>
          )}
          {enlace && (
            <input
              readOnly
              aria-label="Enlace para autorizar en Google"
              value={enlace}
              onFocus={(evento) => evento.currentTarget.select()}
              className={INPUT}
            />
          )}
          {sinRevocar && (
            <div className="space-y-2">
              <p className="text-xs text-ink-muted">
                Los datos de {sinRevocar} se borraron de esta compu, pero Google
                no confirmó que quitó el permiso. Quitalo a mano: copiá esta
                dirección en tu navegador.
              </p>
              <input
                readOnly
                aria-label="Dirección para quitar el permiso"
                value={PERMISOS_GOOGLE}
                onFocus={(evento) => evento.currentTarget.select()}
                className={INPUT}
              />
            </div>
          )}
        </div>
      )}

      {avisoNube && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="text-xs text-ink-muted">
            Si un bot piensa con un modelo de nube, el correo que lee pasa por
            ese proveedor. Con el modelo local, no sale de esta compu.
          </p>
          <Button onClick={() => setAvisoNube(false)}>Entendido</Button>
        </div>
      )}
    </>,
  );
}

/** Sólo las de Gmail: un host viejo no manda `kind`, y entonces todas lo son. */
function soloGmail(cuentas: MailAccount[]): MailAccount[] {
  return cuentas.filter((cuenta) => cuenta.kind !== "imap");
}

/** Lo que dice la cajita cerrada: el estado real del correo, en pocas palabras. */
function estadoDeLaCajita(correo: {
  sinCorreo: boolean;
  status: MailStatus | null;
  error: string | null;
  bloqueado: boolean;
  tieneCliente: boolean;
  cuentas: MailAccount[];
}): [string, EngineDot] {
  if (correo.sinCorreo) return ["no disponible", "falta"];
  if (correo.status === null)
    return correo.error
      ? ["no se pudo leer", "problema"]
      : ["leyendo…", "falta"];
  if (correo.bloqueado) return ["no se puede leer", "problema"];
  if (!correo.tieneCliente) return ["sin configurar", "falta"];
  if (correo.cuentas.length === 0) return ["sin cuentas", "falta"];
  if (correo.cuentas.some((cuenta) => cuenta.status === "reconnect"))
    return ["pide reconectar", "problema"];
  return [
    correo.cuentas.length === 1
      ? "1 cuenta"
      : `${correo.cuentas.length} cuentas`,
    "en uso",
  ];
}
