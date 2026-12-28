import { useCallback, useEffect, useRef, useState } from "react";
import { IconDownload } from "@tabler/icons-react";

import { readAppUpdate, startAppUpdate, type AppUpdate } from "../../app/appUpdateApi";
import { messageOf } from "../../app/errorText";
import { logger } from "../../app/logger";
import { notify } from "../../app/notify";
import { sendToTerminal } from "../../app/terminalInbox";
import { Button } from "../ui/panel";

/** Quieta alcanza con mirar cada tanto: el host le pregunta a GitHub cada media hora. */
const IDLE_MS = 10 * 60_000;
const WORKING_MS = 1000;

function label(update: AppUpdate): string {
  if (update.state === "bajando") return "Descargando";
  if (update.state === "instalando") return "Instalando";
  if (update.state === "reabriendo") return "Reabriendo";
  return "Actualizar Daimon";
}

/**
 * Arriba del perfil, sólo cuando hay una versión publicada más nueva: un clic la baja, la
 * instala y reabre la app. Con la app corrida desde el clon, o sin nada nuevo, no se dibuja.
 */
export function UpdateButton({ collapsed = false }: { collapsed?: boolean }) {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  const working = update !== null && update.state !== "quieta";
  // El motivo se avisa una vez, al terminar lo que esta ventana pidió.
  const asked = useRef(false);

  const take = useCallback((next: AppUpdate) => {
    setUpdate(next);
    if (next.state !== "quieta" || !asked.current) return;
    asked.current = false;
    if (next.error) notify(next.error, "error");
    if (next.command) sendToTerminal({ text: next.command, run: false });
  }, []);

  useEffect(() => {
    let live = true;
    const read = () =>
      readAppUpdate()
        .then((next) => {
          if (live) take(next);
        })
        // Con el host arrancando (o apagándose para actualizar) no hay nada que mostrar: se vuelve a mirar.
        .catch((cause: unknown) => logger.warn("No se pudo mirar si hay una versión nueva:", cause));
    void read();
    const timer = window.setInterval(() => void read(), working ? WORKING_MS : IDLE_MS);
    // La primera mirada puede caer antes de que el host conteste.
    const retry = working ? undefined : window.setTimeout(() => void read(), 15_000);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.clearTimeout(retry);
    };
  }, [working, take]);

  if (!update || (!update.available && !working)) return null;

  const start = async () => {
    asked.current = true;
    try {
      take(await startAppUpdate());
    } catch (cause) {
      asked.current = false;
      notify(messageOf(cause, "No se pudo actualizar."), "error");
    }
  };

  const text = label(update);
  return (
    <Button
      variant="primary"
      onClick={() => void start()}
      disabled={working}
      aria-label={text}
      title={update.latest ? `Versión ${update.latest}` : undefined}
      className="relative mb-1 w-full justify-center gap-2 overflow-hidden disabled:opacity-100"
    >
      {/* Por dónde va se ve en el botón, que se llena; sin número ni circulito. */}
      {working && (
        <span aria-hidden data-liquid className="liquid-fill" style={{ width: `${update.state === "bajando" ? update.progress : 100}%` }} />
      )}
      {(collapsed || !working) && <IconDownload size={15} aria-hidden className="relative shrink-0" />}
      {!collapsed && <span className="relative truncate">{text}</span>}
    </Button>
  );
}
