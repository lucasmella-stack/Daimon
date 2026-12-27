import { Children, forwardRef, type ReactNode } from "react";
import { IconHelpCircle, IconPlus } from "@tabler/icons-react";

import { openConnections } from "../../app/openConnections";

/**
 * Un botón de la barra de un bot: ícono y una palabra. Vacío va apagado, sin
 * borde ni «+» (23/12); con algo puesto, los logos de color de lo que tiene.
 */
export const BotBarButton = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    icon: ReactNode;
    empty?: boolean;
    open?: boolean;
    pressed?: boolean;
    ariaLabel: string;
    onClick: () => void;
  }
>(function BotBarButton({ label, icon, empty = false, open, pressed, ariaLabel, onClick }, ref) {
  const lit = open || pressed;
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-haspopup={open === undefined ? undefined : "dialog"}
      aria-expanded={open}
      aria-pressed={pressed}
      aria-label={ariaLabel}
      data-empty={empty || undefined}
      className={`flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs outline-none transition hover:bg-field hover:text-ink focus-visible:bg-field focus-visible:text-ink ${
        lit ? "bg-field text-ink" : empty ? "text-ink-faint" : "text-ink-soft"
      }`}
    >
      <BarLogos>{icon}</BarLogos>
      <span className="hidden @xl/charla:inline">{label}</span>
    </button>
  );
});

/**
 * Uno solo va suelto; con más de uno se solapan como fichas, cada logo en su
 * círculo del color de la barra para que el de arriba recorte al de abajo.
 */
function BarLogos({ children }: { children: ReactNode }) {
  const logos = Children.toArray(children);
  if (logos.length < 2) return <span className="flex shrink-0 items-center">{logos}</span>;
  return (
    <span className="flex shrink-0 items-center -space-x-1.5">
      {logos.map((logo, i) => (
        <span
          key={i}
          data-bar-logo
          style={{ zIndex: logos.length - i }}
          className="relative flex h-5 w-5 items-center justify-center rounded-full bg-surface ring-1 ring-edge"
        >
          {logo}
        </span>
      ))}
    </span>
  );
}

/** El título de un desplegable de la barra, con su explicación detrás del «?». */
export function BotBarTitle({ children, help }: { children: ReactNode; help: string }) {
  return (
    <div className="flex items-center justify-between px-2 pb-1 pt-1.5">
      <p className="text-2xs font-semibold uppercase tracking-wider text-ink-faint">{children}</p>
      <span title={help} aria-label={help} role="img" className="text-ink-faint hover:text-ink-soft">
        <IconHelpCircle size={14} stroke={1.75} />
      </span>
    </div>
  );
}

/** «+ Conectar», del color de «Crear rama nueva»: lleva a Cerebro → Conexiones, donde se conectan las cuentas y los servicios. */
export function BotBarConnect({ onDone }: { onDone?: () => void }) {
  return (
    <button
      type="button"
      aria-label="Conectar algo nuevo"
      onClick={() => {
        onDone?.();
        openConnections();
      }}
      className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-semibold text-(--color-repo-title) transition hover:bg-field"
    >
      <IconPlus size={14} stroke={2.5} aria-hidden />
      Conectar
    </button>
  );
}
