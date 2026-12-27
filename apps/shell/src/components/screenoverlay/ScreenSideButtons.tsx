import { useEffect, useState, type ReactNode } from "react";
import { IconHandFinger, IconX } from "@tabler/icons-react";

import { AtomIcon } from "../icons/AtomIcon";
import { getCurrentWindow, currentMonitor } from "@tauri-apps/api/window";

import { logger } from "../../app/logger";
import { KEYPAD_GAP_FROM_CENTER, keypadSide, type KeypadSide } from "./keypad";

/**
 * Hacia qué lado abre: se pregunta a Tauri dónde está la ventana y en qué monitor, una
 * vez al montarse. Fuera de Tauri (tests, navegador) queda a la derecha.
 */
function useKeypadSide(): KeypadSide {
  const [side, setSide] = useState<KeypadSide>("right");
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        // Fuera de Tauri `getCurrentWindow` tira en el acto: por eso va dentro del try.
        const win = getCurrentWindow();
        const [position, size, monitor] = await Promise.all([
          win.outerPosition(),
          win.outerSize(),
          currentMonitor(),
        ]);
        if (!alive) return;
        const center = position.x + size.width / 2;
        setSide(keypadSide(center, monitor ? { x: monitor.position.x, width: monitor.size.width } : null));
      } catch (err: unknown) {
        // Sin ventana nativa (navegador, tests) queda a la derecha, lo de siempre.
        logger.warn("No se pudo ubicar la pantallita; los botones salen a la derecha.", err);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return side;
}

/**
 * Los botones de la pantallita cuando Daimon acompaña: el átomo de Hablationx, señalar algo
 * de la pantalla y, debajo, guardarlo. Reemplazan al tablero de seis teclas: hablarle
 * y escribirle es tocarlo a él (o los atajos), y ver es señalar.
 *
 * Un solo bloque sólido con los colores del tema, al costado del monitor que da
 * hacia el centro de la pantalla.
 */
export function ScreenSideButtons({
  looking,
  onPoint,
  onClose,
  closeLabel = "Guardar a Daimon",
  onAtom,
  atomBusy = false,
}: {
  /** La estela está prendida: Daimon mira lo que se dibuja con el mouse. */
  looking: boolean;
  /** Prender la estela (o apagarla, si ya mira). */
  onPoint: () => void;
  onClose: () => void;
  /** Con avisos esperando, la cruz los quita (16/12): «Quitar los avisos». */
  closeLabel?: string;
  /** El átomo (17/12): abre Hablationx; el monitorcito se esconde y queda el cursor de Daimon. */
  onAtom?: () => void;
  /** Mientras se abre la sesión (el permiso de GNOME puede tardar). */
  atomBusy?: boolean;
}) {
  const side = useKeypadSide();
  return (
    <ScreenKeypad side={side}>
      {onAtom && (
        <ScreenKey
          label={atomBusy ? "Abriendo Hablationx…" : "Hablationx: usá la compu hablándole"}
          hint={atomBusy ? undefined : "Hablationx: hablale y usa la compu por vos. Para terminar, mové el mouse, hacé clic o decile «cortá»."}
          active={atomBusy ? true : undefined}
          onClick={onAtom}
        >
          <AtomIcon size={20} />
        </ScreenKey>
      )}
      <ScreenKey
        label={looking ? "Mirando: dibujá lo que querés mostrarle" : "Señalar algo de la pantalla"}
        hint={looking ? undefined : "Señalar: dibujá con el mouse lo que querés mostrarle (click derecho cancela)"}
        active={looking ? true : undefined}
        onClick={onPoint}
      >
        <IconHandFinger size={16} />
      </ScreenKey>
      <ScreenKey label={closeLabel} danger onClick={onClose}>
        <IconX size={16} />
      </ScreenKey>
    </ScreenKeypad>
  );
}

/** El bloque de teclas al costado del monitor: el mismo en la bola y en el nodo de Argos. */
export function ScreenKeypad({ side, children }: { side: KeypadSide; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Daimon acompañante"
      data-side={side}
      className="screen-keypad absolute top-1/2 z-10 grid w-max -translate-y-1/2 grid-cols-1 gap-px overflow-hidden rounded-xl border border-b-[3px] border-(--color-divider)"
      style={
        side === "right"
          ? { left: `calc(50% + ${KEYPAD_GAP_FROM_CENTER}px)` }
          : { right: `calc(50% + ${KEYPAD_GAP_FROM_CENTER}px)` }
      }
    >
      {children}
    </div>
  );
}

/** Lo que está pasando (la estela mirando) lleva el acento del tema. */
const KEY_LOOK = {
  danger: "text-rose-500",
  active: "bg-(--color-accent) text-(--color-surface)",
  idle: "text-(--color-ink-soft)",
} as const;

function keyLook(danger?: boolean, active?: boolean): keyof typeof KEY_LOOK {
  if (danger) return "danger";
  return active ? "active" : "idle";
}

/** Una tecla del bloque: al apretarla se oscurece y el ícono baja un píxel. */
export function ScreenKey({
  label,
  hint,
  danger,
  active,
  onClick,
  children,
}: {
  label: string;
  /** Lo que dice al pasar el mouse, si explica más que el nombre. */
  hint?: string;
  danger?: boolean;
  /** Sólo mientras mira: `undefined` en las teclas que son acciones. */
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={hint ?? label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`screen-key relative flex h-8 w-9 items-center justify-center ${KEY_LOOK[keyLook(danger, active)]}`}
    >
      <span className="screen-key-cap">{children}</span>
    </button>
  );
}
