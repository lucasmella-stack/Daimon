import { opcionesDeAviso, type ProactiveNotification } from "../../app/proactive";
import { DialogBubble, type DialogChoice } from "./DialogBubble.js";

export interface AvisoAcciones {
  onAct?: (id: string) => void;
  onDismiss?: (id: string) => void;
  onOpen?: (id: string) => void;
}

/** Las opciones de un aviso con lo que hace cada una en esta ventana. */
export function opcionesDe(n: ProactiveNotification, acciones: AvisoAcciones): DialogChoice[] {
  const hacer = { act: acciones.onAct, dismiss: acciones.onDismiss, open: acciones.onOpen };
  return opcionesDeAviso(n).map((o) => ({ label: o.label, disabled: o.disabled, onSelect: () => hacer[o.accion]?.(n.id) }));
}

/** Un aviso en la caja de diálogo del chat, con sus opciones adentro: la usan el monitorcito y la campanita. */
export function AvisoCaja({ aviso, ...acciones }: { aviso: ProactiveNotification } & AvisoAcciones) {
  return (
    <div className="w-72">
      <DialogBubble
        key={aviso.text}
        text={aviso.text}
        lifted
        privado={aviso.private}
        choices={opcionesDe(aviso, acciones)}
      />
    </div>
  );
}
