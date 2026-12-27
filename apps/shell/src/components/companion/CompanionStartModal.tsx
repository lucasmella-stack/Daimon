import { useEffect, useRef, useState } from "react";

import { COMPANION_REPLY_OPTIONS, type CompanionReply } from "../../app/companion";
import { LOCAL_TARGET } from "../../app/modelTags";
import { API_PROVIDERS } from "../../app/providers/catalog";
import { forgetScreenPermission, getScreenPermission, type ScreenPermission } from "../../app/screenPermission";
import { visionCloudOptions } from "../../app/stack/visionOffer";
import { parseSlotValue } from "../../app/teamSlots";
import { useVisionRoute } from "../../hooks/useVisionRoute";
import { HelpHint } from "../ui/HelpHint";
import { Modal } from "../ui/Modal";
import { Segmented } from "../ui/Segmented";
import { Select } from "../ui/Select";
import { Button } from "../ui/panel";
import { messageOf } from "../../app/errorText";

/** Quién lee lo que se le señala a Daimon, dicho antes de sacarlo. */
function eyesNotice({
  checking,
  known,
  failedToLoad,
  cloud,
  provider,
}: {
  /** El host está probando el modelo recién elegido. */
  checking: boolean;
  /** El host ya dijo con qué ve. */
  known: boolean;
  failedToLoad: boolean;
  cloud: boolean;
  provider: string;
}): string {
  if (checking) return "Comprobando que ese modelo vea…";
  if (!known) {
    return failedToLoad
      ? "No pude saber con qué modelo ve: miralo en Modelos antes de señalarle algo privado."
      : "Comprobando con qué modelo ve…";
  }
  if (cloud) return `Lo que le señales se manda a ${provider}.`;
  return "Lo que le señales lo lee tu modelo local: no sale de esta máquina. Es más lento (unos 40 segundos por imagen).";
}

/**
 * Lo que se pregunta antes de sacar a Daimon a la pantallita: si contesta por
 * voz o por escrito, con qué ve, y el aviso de quién lee lo que se le señala.
 * Corto a propósito: un interruptor, un desplegable y un botón. Nada se guarda hasta sacarlo.
 */
export function CompanionStartModal({
  open,
  name,
  reply,
  onStart,
  onClose,
}: {
  open: boolean;
  /** El personaje elegido: el botón y el título lo nombran. */
  name: string;
  /** Lo que se eligió la última vez. */
  reply: CompanionReply;
  onStart: (reply: CompanionReply) => void;
  onClose: () => void;
}) {
  // El cuerpo sólo existe con el modal abierto: recién ahí se le pregunta al host con qué ve.
  return open ? <CompanionStart name={name} reply={reply} onStart={onStart} onClose={onClose} /> : null;
}

function CompanionStart({
  name,
  reply,
  onStart,
  onClose,
}: {
  name: string;
  reply: CompanionReply;
  onStart: (reply: CompanionReply) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<CompanionReply>(reply);
  const [checking, setChecking] = useState(false);
  // Donde la captura es nativa (Linux) el sistema guarda el permiso de pantalla: se muestra y se puede retirar.
  const [permission, setPermission] = useState<ScreenPermission | null>(null);
  const [forgetError, setForgetError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getScreenPermission().then((found) => {
      if (alive) setPermission(found);
    });
    return () => {
      alive = false;
    };
  }, []);
  const [forgetting, setForgetting] = useState(false);
  const forget = async () => {
    setForgetting(true);
    try {
      await forgetScreenPermission();
      setForgetError(null);
      setPermission({ native: true, granted: false });
    } catch (cause) {
      setForgetError(messageOf(cause, "No se pudo olvidar el permiso de pantalla."));
      // Puede haber quedado a medias (Daimon lo olvidó y el sistema no lo retiró): se
      // vuelve a preguntar cómo quedó en vez de seguir mostrando lo de antes.
      setPermission(await getScreenPermission());
    } finally {
      setForgetting(false);
    }
  };
  const vision = useVisionRoute();
  const { route, connections, models, error } = vision;

  // Lo que el host tiene guardado, y lo elegido acá que todavía no se guardó. Se guarda
  // recién al sacar a Daimon: antes se guardaba al tocar el desplegable, y "Cancelar" dejaba
  // la vista cambiada para todas las imágenes del chat.
  const [pending, setPending] = useState<string | null>(null);
  const savedCloud = Boolean(route && route.target !== LOCAL_TARGET && route.available !== false);
  const saved = savedCloud ? `${route!.target}/${route!.model ?? ""}` : LOCAL_TARGET;
  const value = pending ?? saved;
  const chosen = parseSlotValue(value);
  const cloud = chosen.target !== LOCAL_TARGET;
  const options = [
    { value: LOCAL_TARGET, label: "Tu modelo local" },
    ...visionCloudOptions(connections, models).map((option) => ({ value: option.value, label: option.label })),
  ];
  // Un modelo en uso que el catálogo todavía no trajo se muestra igual.
  if (!options.some((option) => option.value === value)) options.push({ value, label: route?.model ?? value });
  const owner = cloud ? connections.find((connection) => connection.id === chosen.target) : undefined;
  const provider = API_PROVIDERS.find((item) => item.id === owner?.provider)?.name ?? owner?.label ?? "un proveedor de nube";

  // Cerraron el modal: lo que estaba esperando al host no saca a Daimon cuando vuelve.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const start = async () => {
    if (pending !== null && pending !== saved) {
      setChecking(true);
      // El host le muestra una imagen de prueba al modelo antes de aceptarlo: tarda unos segundos.
      const accepted = await vision.choose(chosen.target, cloud ? chosen.model : null);
      if (!open.current) return;
      setChecking(false);
      // No ve: el motivo queda a la vista y el desplegable vuelve a lo que de verdad está en uso.
      setPending(null);
      if (!accepted) return;
    }
    onStart(picked);
  };

  const notice = eyesNotice({ checking, known: Boolean(route), failedToLoad: Boolean(error), cloud, provider });

  return (
    <Modal
      open
      onClose={onClose}
      title={`${name} acompañante`}
      size="sm"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" size="md" disabled={checking} onClick={() => void start()}>
            Sacar a {name}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* El rótulo arriba y el control a todo el ancho: lado a lado no entran en un modal chico. */}
        <div className="flex flex-col gap-2">
          <span className="text-sm text-ink">Respuesta</span>
          <Segmented aria-label="Cómo contesta" value={picked} options={[...COMPANION_REPLY_OPTIONS]} onChange={setPicked} className="w-full" />
        </div>
        <div className="flex flex-col gap-2">
          {/* Quién lee lo que se le señala y el permiso de pantalla, en el «?»: escrito
              abajo cargaba el formulario. */}
          <span className="flex items-center gap-1.5 text-sm text-ink">
            Visión
            <HelpHint label="Visión">
              <p>
                {name} sólo mira tu pantalla cuando le señalás algo. {notice}
              </p>
              {permission?.native && permission.granted && (
                <p className="flex flex-wrap items-center gap-x-2">
                  El sistema ya le dio permiso para ver la pantalla.
                  <button
                    type="button"
                    disabled={forgetting}
                    onClick={() => void forget()}
                    className="press text-ink-soft underline underline-offset-2 hover:text-ink disabled:opacity-60"
                  >
                    {forgetting ? "Olvidando…" : "Olvidar el permiso"}
                  </button>
                </p>
              )}
              {permission?.native && !permission.granted && (
                <p>
                  La primera vez que le señales algo, el sistema te va a pedir permiso para ver la pantalla. Si no ves
                  el diálogo, buscalo con Alt+Tab.
                </p>
              )}
            </HelpHint>
          </span>
          <Select aria-label="Con qué ve" value={value} options={options} onChange={setPending} disabled={!route || checking} />
        </div>
        {forgetError && (
          <p role="alert" className="text-xs leading-relaxed text-rose-400">
            {forgetError}
          </p>
        )}
        {/* El motivo del host cuando rechaza un modelo que no ve. */}
        {route && error && !checking && pending === null && (
          <p role="alert" className="text-xs leading-relaxed text-rose-400">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
