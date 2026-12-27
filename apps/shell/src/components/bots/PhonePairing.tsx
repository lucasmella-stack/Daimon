import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";

import {
  fetchPhoneStatus,
  newPairingCode,
  removePhone,
  savePhonePermissions,
  type PairingCode,
  type PhonePermissions,
  type PhoneStatus,
} from "../../app/phoneApi";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { Modal } from "../ui/Modal";
import { ConfirmButton } from "../ui/ConfirmButton";
import { Button } from "../ui/panel";
import { botTimeAgo } from "./botTime";
import { messageOf } from "../../app/errorText";

/** Cada cuánto se mira si el teléfono ya canjeó el código. */
const POLL_MS = 2500;

/**
 * Conectar el teléfono (idea de OpenBot, reescrita): la computadora muestra un QR con su
 * dirección en la red de casa y un código de un uso que vence a los 10 minutos; la app del
 * teléfono lo escanea y queda con su propia llave. Acá también se ven los teléfonos y se quitan.
 */
/** El «?» del título. El teléfono entra por la dirección que va en el código (hoy, la de Tailscale). */
const AYUDA =
  "El teléfono entra por la dirección que va en el código: con Tailscale prendido en el teléfono, también desde fuera de casa. Por su puerta pasa sólo lo que usa la app; aprobar un envío o borrar algo sigue siendo cosa de acá.";

export function PhonePairing({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const known = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchPhoneStatus();
      setStatus(next);
      setError(null);
      return next;
    } catch (err) {
      setError(messageOf(err));
      return null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setCode(null);
      setPaired(null);
      return;
    }
    void refresh();
  }, [open, refresh]);

  // Con el QR a la vista: el reloj del vencimiento y mirar si apareció un teléfono nuevo.
  useEffect(() => {
    if (!open || !code) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void refresh().then((next) => {
        const fresh = next?.devices.find((device) => !known.current?.has(device.id));
        if (fresh) {
          setPaired(fresh.name);
          setCode(null);
        }
      });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, code, refresh]);

  const showCode = async () => {
    setPaired(null);
    try {
      known.current = new Set((status?.devices ?? []).map((device) => device.id));
      setCode(await newPairingCode());
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const left = code ? Math.max(0, Math.round((Date.parse(code.expires_at) - now) / 1000)) : 0;
  const expired = code !== null && left === 0;

  return (
    <Modal open={open} onClose={onClose} title="Conectar el teléfono" help={AYUDA} size="md">
      <div className="space-y-4 text-sm text-ink-soft">
        {status && !status.enabled ? (
          <p>
            La puerta del teléfono está apagada. Se prende con <code className="text-ink">DAIMON_PHONE_DOOR=1</code> en{" "}
            <code className="text-ink">services/host/.env</code> y reiniciando el host.
          </p>
        ) : code && !expired ? (
          <div className="flex flex-col items-center gap-3">
            <QrCode text={code.qr} />
            <p className="text-center">
              Abrí Daimon en el teléfono, tocá <span className="text-ink">Conectar</span> y escaneá el código.
            </p>
            <p className="text-xs text-ink-faint">
              Vence en {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} · sirve una sola vez · {code.url ?? "desde afuera, por el relevo"}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            {paired && <p className="text-emerald-400">Listo: «{paired}» quedó conectado.</p>}
            {expired && <p className="text-ink-muted">El código venció. Pedí otro.</p>}
            <Button variant="primary" size="md" onClick={() => void showCode()}>
              Mostrar el código
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-rose-300">
            {error}
          </p>
        )}
        {status?.permissions && (
          <PhonePermissionsSection
            permissions={status.permissions}
            onSaved={(permissions) => setStatus((current) => (current ? { ...current, permissions } : current))}
            onError={setError}
          />
        )}
        {status && status.devices.length > 0 && (
          <section aria-label="Teléfonos conectados" className="border-t border-divider pt-3">
            <p className="pb-1 text-xs text-ink-faint">Teléfonos conectados</p>
            <ul className="divide-y divide-divider">
              {status.devices.map((device) => (
                <li key={device.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ink">{device.name}</p>
                    <p className="text-xs text-ink-faint">visto {botTimeAgo(device.last_seen_at)}</p>
                  </div>
                  <ConfirmButton
                    size="sm"
                    danger
                    label="Quitar"
                    question={`¿Quitar «${device.name}»?`}
                    onConfirm={async () => {
                      await removePhone(device.id);
                      await refresh();
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  );
}

const IDLE_OPTIONS: { value: string; label: string }[] = [
  { value: "7", label: "7 días" },
  { value: "30", label: "30 días" },
  { value: "90", label: "90 días" },
  { value: "0", label: "Nunca" },
];

/**
 * Qué puede hacer el teléfono desde lejos: abrir la consola
 * de una sesión, cambiar el Equipo, y cuándo vence su llave si no se usa. Se cambia sólo desde acá:
 * la puerta del teléfono no deja pasar esta ruta.
 */
function PhonePermissionsSection({
  permissions,
  onSaved,
  onError,
}: {
  permissions: PhonePermissions;
  onSaved: (next: PhonePermissions) => void;
  onError: (text: string | null) => void;
}) {
  const save = async (changes: Partial<PhonePermissions>) => {
    try {
      onSaved(await savePhonePermissions(changes));
      onError(null);
    } catch (err) {
      onError(messageOf(err));
    }
  };
  return (
    <section aria-label="Qué puede hacer el teléfono" className="space-y-3 border-t border-divider pt-3">
      <p className="text-xs text-ink-faint">Qué puede hacer el teléfono</p>
      <label className="flex items-center justify-between gap-3">
        <span>Abrir la consola de una sesión de Código</span>
        <Switch
          checked={permissions.terminal}
          onChange={(terminal) => void save({ terminal })}
          aria-label="Abrir la consola desde el teléfono"
        />
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>Cambiar el Equipo, el Proactivo y la política</span>
        <Switch
          checked={permissions.team}
          onChange={(team) => void save({ team })}
          aria-label="Cambiar el Equipo desde el teléfono"
        />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span>La llave vence si no se usa en</span>
        <Segmented
          size="sm"
          aria-label="Vencimiento de la llave del teléfono"
          value={String(permissions.idle_days)}
          options={IDLE_OPTIONS}
          onChange={(value) => void save({ idle_days: Number(value) as PhonePermissions["idle_days"] })}
        />
      </div>
    </section>
  );
}

/** El QR dibujado con un solo `path` (cuadros oscuros sobre fondo claro, con su margen). */
export function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: "M", border: 2 });
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size: qr.size, path: d };
  }, [text]);
  return (
    <svg
      role="img"
      aria-label="Código QR para conectar el teléfono"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="h-56 w-56 rounded-lg"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
