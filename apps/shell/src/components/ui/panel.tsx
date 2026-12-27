/**
 * Las piezas de las pantallas de configuración (Cerebro, Ajustes…).
 *
 * Salen de Cerebro → Modelos, que fijó el estándar: una cabecera de página,
 * grupos con etiqueta chica arriba y una tarjeta con filas separadas por
 * divisorias, y en cada fila el nombre y su descripción a la izquierda y el
 * control a la derecha. Todas las pantallas usan estas piezas en vez de
 * dibujar su propia variante, para que se lean igual. El porqué de cada
 * decisión está en docs/guides/ui-standard.md.
 */
import { useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { IconMinus, IconPlus } from "@tabler/icons-react";
import { parseTypedNumber } from "@daimon/core";

import { GroupStyleContext } from "./groupStyle";
import { HelpHint } from "./HelpHint";

/** Anillo de foco de teclado, igual en toda la app. */
export const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/**
 * Página: título, descripción, aviso de guardado opcional y los grupos. En modo
 * plano (el Cerebro) la página no pone margen lateral: las divisorias de los
 * grupos llegan a los bordes y el margen lo lleva cada fila (`ROW_INSET`).
 */
export function Page({
  title,
  description,
  status,
  actions,
  children,
}: {
  /** Sin título ni descripción no hay cabecera: la sección se explica sola. */
  title?: string;
  description?: ReactNode;
  /** Texto efímero a la derecha ("Guardado"); se anuncia a lectores de pantalla. */
  status?: string;
  /** Botones de la cabecera (p. ej. "Actualizar"). */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const flat = useContext(GroupStyleContext) === "flat";
  const header = title !== undefined || description !== undefined || status !== undefined || actions !== undefined;
  return (
    <div className={`w-full pb-8 pt-2 text-ink-soft ${flat ? "" : "px-4 sm:px-6 lg:px-8"}`}>
      <section className="py-5">
        {header && (
          <div className={`mb-6 flex items-start justify-between gap-4 ${flat ? ROW_INSET : ""}`}>
            <div className="min-w-0">
              {title && <h2 className="text-base font-medium text-ink">{title}</h2>}
              {description && <p className="mt-1 text-xs text-ink-muted">{description}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-3 pt-1">
              {status !== undefined && (
                <span aria-live="polite" className="text-xs text-ink-faint">
                  {status}
                </span>
              )}
              {actions}
            </div>
          </div>
        )}
        <div className="space-y-6">{children}</div>
      </section>
    </div>
  );
}

/** El margen lateral de las filas; en modo plano, etiqueta y letra chica se alinean con él. */
const ROW_INSET = "px-4";

/** Etiqueta de grupo: chica, en mayúsculas, apagada. Con `help`, lleva el signo de pregunta al lado. */
export function GroupLabel({ children, help }: { children: ReactNode; help?: string }) {
  const flat = useContext(GroupStyleContext) === "flat";
  return (
    <p className={`mb-2 flex items-center gap-1.5 text-2xs uppercase tracking-wide text-ink-faint ${flat ? ROW_INSET : ""}`}>
      {children}
      {help && typeof children === "string" && <HelpHint label={children}>{help}</HelpHint>}
    </p>
  );
}

/** Tarjeta con filas separadas por divisorias. */
export const CARD = "divide-y divide-edge overflow-hidden rounded-xl border border-edge bg-surface-raised";
/** Las mismas filas sin tarjeta: sólo líneas. */
const FLAT = "divide-y divide-edge border-y border-edge";

/**
 * Grupo: etiqueta + tarjeta. `hint` va debajo de la tarjeta, para la letra
 * chica que antes cada pantalla ponía donde podía.
 */
export function Group({
  label,
  help,
  hint,
  role,
  blocks = false,
  children,
}: {
  label?: string;
  /** Qué es el grupo: sale en un cartelito al tocar el signo de pregunta del título. */
  help?: string;
  hint?: ReactNode;
  /** `radiogroup` cuando las filas son RadioRow; toma `label` como aria-label. */
  role?: "radiogroup";
  /** Cada fila es un bloque suelto de relleno más claro, sin líneas entre ellas (`.deck-rows`). */
  blocks?: boolean;
  children: ReactNode;
}) {
  const flat = useContext(GroupStyleContext) === "flat";
  return (
    <div>
      {label && <GroupLabel help={help}>{label}</GroupLabel>}
      <div role={role} aria-label={role ? label : undefined} className={blocks ? `deck-rows flex flex-col gap-2 ${flat ? ROW_INSET : ""}` : flat ? FLAT : CARD}>
        {children}
      </div>
      {hint && <p className={`mt-2 text-xs text-ink-faint ${flat ? ROW_INSET : ""}`}>{hint}</p>}
    </div>
  );
}

/** Fila: nombre y descripción a la izquierda, el control a la derecha. */
export function Row({
  title,
  help,
  helpLabel,
  description,
  children,
}: {
  title: ReactNode;
  /** Qué es la fila: va en un cartelito junto al título, en vez de escrito debajo. */
  help?: string;
  /** Cómo se nombra la fila en la ayuda, si el título no es un texto o se repite en otras filas. */
  helpLabel?: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const helpName = helpLabel ?? (typeof title === "string" ? title : undefined);
  return (
    <div className={`flex items-center justify-between gap-4 ${ROW_INSET} py-3`}>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-sm text-ink">
          {title}
          {help && helpName && <HelpHint label={helpName}>{help}</HelpHint>}
        </p>
        {description && <p className="mt-0.5 text-xs text-ink-muted">{description}</p>}
      </div>
      {children !== undefined && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

/**
 * Rejilla de métricas separada por líneas finas, sin cajas. Cada celda dibuja
 * su borde de abajo y de la derecha; la rejilla se corre un píxel hacia afuera
 * (`-mb-px -mr-px`) y el envoltorio (`overflow-hidden`) recorta esos bordes del
 * contorno, que ya dibuja el grupo. Así las líneas quedan sólo entre celdas,
 * también en la última fila incompleta.
 */
export function MetricGrid({
  columns = "grid-cols-2 sm:grid-cols-3",
  children,
}: {
  /** Clases de columnas de Tailwind (p. ej. `grid-cols-2 sm:grid-cols-4`). */
  columns?: string;
  children: ReactNode;
}) {
  return (
    <div className="overflow-hidden">
      <div data-testid="metric-grid" className={`grid ${columns} -mb-px -mr-px`}>
        {children}
      </div>
    </div>
  );
}

/** Las líneas de una celda de `MetricGrid`, para celdas con otra forma. */
export const METRIC_CELL_EDGES = "border-b border-r border-edge";

/**
 * Celda de `MetricGrid`: título chico y valor que envuelve en vez de
 * recortarse. El valor completo viaja en `title` para poder leerlo sin cortar.
 */
export function MetricCell({ title, value }: { title: ReactNode; value: string }) {
  return (
    <div data-testid="metric-cell" className={`${METRIC_CELL_EDGES} ${ROW_INSET} py-3`}>
      <p className="text-xs text-ink-muted">{title}</p>
      <p className="mt-0.5 break-words text-sm text-ink" title={value}>
        {value}
      </p>
    </div>
  );
}

/** Opción de un grupo excluyente, con el radio visible a la izquierda. */
export function RadioRow({
  selected,
  onSelect,
  label,
  description,
  help,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  description?: string;
  /** Qué es la opción: va en un cartelito al lado, en vez de escrito debajo. */
  help?: string;
}) {
  const button = (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`flex w-full items-center gap-3 px-4 py-3 text-left transition ${FOCUS_RING} ${
        selected ? "bg-field" : "hover:bg-field/60"
      }`}
    >
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          selected ? "border-ink-muted" : "border-edge"
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${selected ? "bg-ink" : "bg-transparent"}`} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-xs text-ink-muted">{description}</span>}
      </span>
    </button>
  );
  if (!help) return button;
  // El signo va al lado y afuera del botón: un botón no puede ir dentro de otro.
  return (
    <div className="flex items-center gap-2 pr-4">
      <div className="min-w-0 flex-1">{button}</div>
      <HelpHint label={label}>{help}</HelpHint>
    </div>
  );
}

/** El número de un contador que se puede tocar y escribir: su valor crudo y qué hacer con lo escrito. */
export type StepperEdit = {
  /** El valor en la unidad en que se escribe (minutos, segundos, pasos…). */
  value: number;
  /** Cómo se nombra el campo, con su unidad: «Tiempo de inactividad, en minutos». */
  label: string;
  /** Lo escrito, ya leído como número; quien lo recibe lo lleva a su rango. */
  onChange: (value: number) => void;
};

/**
 * − valor + compacto, para números con rango. Con `edit`, el valor del medio también se toca y
 * se escribe: se guarda al salir o con Enter; Escape lo deja como estaba.
 */
export function Stepper({
  value,
  onDecrease,
  onIncrease,
  decreaseLabel,
  increaseLabel,
  edit,
}: {
  value: string;
  onDecrease: () => void;
  onIncrease: () => void;
  decreaseLabel: string;
  increaseLabel: string;
  edit?: StepperEdit;
}) {
  const btn = `press flex h-7 w-7 items-center justify-center text-ink-muted hover:bg-field hover:text-ink ${FOCUS_RING}`;
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const commit = () => {
    const typed = draft === null || cancelled.current ? null : parseTypedNumber(draft);
    cancelled.current = false;
    setDraft(null);
    if (edit && typed !== null && typed !== edit.value) edit.onChange(typed);
  };
  return (
    <div className="flex shrink-0 items-center divide-x divide-edge rounded-lg border border-edge">
      <button type="button" onClick={onDecrease} aria-label={decreaseLabel} className={`${btn} rounded-l-lg`}>
        <IconMinus size={14} stroke={1.75} />
      </button>
      {edit ? (
        <input
          type="text"
          inputMode="numeric"
          aria-label={edit.label}
          value={draft ?? value}
          // Al tocarlo queda vacío, con el valor de guía: lo que se escribe reemplaza, no se suma al final.
          onFocus={() => setDraft("")}
          placeholder={draft === null ? undefined : String(edit.value)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              cancelled.current = true;
              event.currentTarget.blur();
            }
          }}
          className={`h-7 w-16 bg-transparent text-center font-mono text-xs tabular-nums text-ink outline-none placeholder:text-ink-faint focus:bg-field ${FOCUS_RING}`}
        />
      ) : (
        <span className="w-16 text-center font-mono text-xs tabular-nums text-ink">{value}</span>
      )}
      <button type="button" onClick={onIncrease} aria-label={increaseLabel} className={`${btn} rounded-r-lg`}>
        <IconPlus size={14} stroke={1.75} />
      </button>
    </div>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  // Sólido invertido desde los tokens: claro sobre oscuro y al revés.
  primary: "bg-ink text-surface hover:opacity-85",
  secondary: "border border-edge bg-surface-raised text-ink-soft hover:bg-field hover:text-ink",
  ghost: "text-ink-muted hover:bg-field hover:text-ink",
  danger: "border border-red-400/30 text-red-400 hover:bg-red-400/10",
};

/**
 * Botón estándar. Todos llevan `press` (index.css): al pulsar encoge y al
 * soltar vuelve con una curva sin rebote, el gesto de Create menu de
 * bencho.dev. `size="sm"` para cabeceras y filas, `md` para acciones sueltas.
 * La letra va en negrita (`font-semibold`: Manrope trae 400 y 600, y `medium` sale normal), para que se lea como un botón; al lado de un campo, centrado.
 */
export function Button({
  variant = "secondary",
  size = "sm",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md" }) {
  const sizing = size === "sm" ? "h-7 px-2.5 text-xs gap-1.5" : "h-9 px-3.5 text-sm gap-2";
  return (
    <button
      type="button"
      {...rest}
      className={`press inline-flex shrink-0 items-center justify-center rounded-lg font-semibold disabled:pointer-events-none disabled:opacity-40 ${sizing} ${BUTTON_VARIANTS[variant]} ${FOCUS_RING} ${className}`}
    />
  );
}

/**
 * "Guardado" durante 1,5 s después de cada cambio. Devuelve el texto para
 * `Page.status` y la función a llamar al guardar.
 */
export function useSavedFlash(): [string, () => void] {
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  const flash = () => {
    setSaved(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaved(false), 1500);
  };
  return [saved ? "Guardado" : "", flash];
}
