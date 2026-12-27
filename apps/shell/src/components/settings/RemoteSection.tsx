import { useState } from "react";

import {
  getBackendHost,
  getDaimonApiKey,
  setBackendHost,
  setDaimonApiKey,
} from "../../app/remote";
import { IconDevices } from "@tabler/icons-react";

import { EngineTiles } from "../stack/EngineTiles";
import { StateButton } from "../ui/StateButton";


/**
 * Remote connection: the backend host (for phone-over-Tailscale use) and the
 * shared-secret API key sent as `X-Daimon-Key` on every request to host-rs/
 * host-python (see `services/host-rs/src/auth.rs`). Both persist to localStorage
 * via `app/remote.ts`; a host change needs an app reload to take effect (the
 * service base URLs are read at module load).
 */
export function RemoteSection() {
  const [host, setHost] = useState(() => getBackendHost());
  const [key, setKey] = useState(() => getDaimonApiKey());
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);


  const save = () => {
    const hostChanged = host.trim().replace(/\/+$/, "") !== getBackendHost();
    setBackendHost(host);
    setDaimonApiKey(key);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
    // Base URLs are resolved once at import; a new host only applies after reload.
    if (hostChanged) setTimeout(() => window.location.reload(), 600);
  };

  const inputClass =
    "w-full rounded-lg bg-field px-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";
  const savedHost = getBackendHost();

  return (
    <EngineTiles
      label="Conexión remota"
      tiles={[
        {
          id: "remote",
          name: "Otro dispositivo",
          logo: <IconDevices aria-hidden size={18} className="shrink-0 text-ink-soft" />,
          status: savedHost ? savedHost.replace(/^https?:\/\//, "") : "sólo esta compu",
          dot: savedHost ? "en uso" : "falta",
          hint: "Host del backend y API key para usar Daimon desde otro dispositivo (por ejemplo, el teléfono por Tailscale).",
        },
      ]}
      selected={open ? "remote" : null}
      onSelect={() => setOpen((current) => !current)}
      add={{ what: "otro dispositivo", open: () => setOpen(true) }}
    >
      <div className="space-y-3 px-4 py-3">
        <label className="block text-xs text-ink-muted">
          <span className="mb-1 block">Host del backend</span>
          <input
            type="text"
            value={host}
            autoComplete="off"
            placeholder="http://mipc.tailnet.ts.net  (vacío = localhost)"
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
            }}
            className={inputClass}
          />
          <span className="mt-1 block text-2xs text-ink-faint">
            Sólo esquema + host, sin puerto. Cada servicio (chat, voz, modelo) usa su puerto propio.
          </span>
        </label>
        <label className="block text-xs text-ink-muted">
          <span className="mb-1 block">API key</span>
          <input
            type="password"
            value={key}
            autoComplete="off"
            placeholder="Pegá la clave de tu computadora"
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
            }}
            className={inputClass}
          />
          <span className="mt-1 block text-2xs text-ink-faint">
            Vacío = sin autenticar (sólo para uso en localhost). Ambos backends deben tener el mismo valor en{" "}
            <code className="rounded bg-edge px-1 py-0.5">DAIMON_API_KEY</code>.
          </span>
        </label>
        <StateButton
          variant="primary"
          labels={{ idle: "Guardar", saved: "Guardado" }}
          state={saved ? "saved" : "idle"}
          onClick={save}
        />
      </div>
    </EngineTiles>
  );
}
