// Calcado del selector de esfuerzo de Claude Code: "Esfuerzo Alto" arriba y
// una pista de puntos de "Más rápido" a "Más inteligente" con una perilla que
// viaja entre ellos. Las paradas son las variantes que el modelo tiene de
// verdad (el host las saca de models.dev, como opencode), más "Default" al
// principio. Un modelo que no razona no muestra selector.
import { useRef, useState, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';

import { DEFAULT_VARIANT, readVariantFor, saveVariant, variantLabel } from '../../app/effort';
import type { ChatModelOption } from '../../app/models';
import { useModelVariants } from '../../hooks/useModelVariants';
import { FOCUS_RING } from '../ui/panel';
import { Popover } from '../ui/Popover';

// El mismo muelle firme y sin rebote que el indicador de `Segmented`.
const KNOB_TRANSITION = { type: 'spring', stiffness: 500, damping: 40 } as const;

export function EffortSelect({ model }: { model: ChatModelOption | undefined }) {
  const variants = useModelVariants(model?.id);
  const [chosen, setChosen] = useState<{ modelId: string; variant: string } | null>(null);
  if (!model || variants.length === 0) return null;

  const stops = [DEFAULT_VARIANT, ...variants];
  const current =
    chosen?.modelId === model.id && stops.includes(chosen.variant)
      ? chosen.variant
      : readVariantFor(model.id, variants);
  const pick = (variant: string) => {
    saveVariant(model.id, variant);
    setChosen({ modelId: model.id, variant });
  };
  return <EffortPicker variants={variants} value={current} onChange={pick} />;
}

/**
 * El esfuerzo al lado del modelo, en la caja: «Alto» y, al tocarlo, la pista. Lo usan el chat (que
 * lo guarda por modelo) y los bots (que lo guarda el host); el desplegable de modelos no lo lleva.
 * `value` es una de `variants` o `DEFAULT_VARIANT`.
 */
export function EffortPicker({
  variants,
  value,
  onChange,
}: {
  variants: string[];
  value: string;
  onChange: (variant: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  if (variants.length === 0) return null;
  const stops = [DEFAULT_VARIANT, ...variants];
  const current = stops.includes(value) ? value : DEFAULT_VARIANT;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Esfuerzo: ${variantLabel(current)}`}
        title="Esfuerzo de razonamiento"
        className={`press shrink-0 rounded-md px-1.5 py-1 text-xs text-ink-faint transition hover:bg-field hover:text-ink-soft ${FOCUS_RING}`}
      >
        {variantLabel(current)}
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="top-end"
        role="dialog"
        aria-label="Esfuerzo"
      >
        <div className="w-[min(17rem,calc(100vw-1rem))] p-3">
          <p className="flex items-baseline gap-2 text-sm">
            <span className="text-ink-faint">Esfuerzo</span>
            <span className="font-medium text-ink">{variantLabel(current)}</span>
          </p>
          <div className="mt-4 flex justify-between text-xs text-ink-faint">
            <span>Más rápido</span>
            <span>Más inteligente</span>
          </div>
          <EffortTrack stops={stops} value={current} onChange={onChange} />
        </div>
      </Popover>
    </>
  );
}

/** La perilla y cuánto sobresale la pista a cada lado (para que la perilla no quede afuera en los extremos). */
const KNOB_WIDTH = 14;
const TRACK_BLEED = 8;

const NEXT_KEY: Record<string, 1 | -1 | 'first' | 'last'> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  Home: 'first',
  End: 'last',
};

/** La pista: una parada por variante y una perilla que salta a la elegida (flechas, Inicio, Fin o clic). */
export function EffortTrack({
  stops,
  value,
  onChange,
}: {
  stops: string[];
  value: string;
  onChange: (variant: string) => void;
}) {
  const reduceMotion = useReducedMotion();
  const index = Math.max(0, stops.indexOf(value));
  const last = stops.length - 1;
  const at = (i: number) => `${(i / last) * 100}%`;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = NEXT_KEY[event.key];
    if (move === undefined) return;
    event.preventDefault();
    let next = Math.min(last, Math.max(0, index + (typeof move === 'number' ? move : 0)));
    if (move === 'first') next = 0;
    if (move === 'last') next = last;
    if (next !== index) onChange(stops[next]!);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Esfuerzo"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={index}
      aria-valuetext={variantLabel(value)}
      onKeyDown={onKeyDown}
      className={`mt-2 rounded-lg bg-field px-5 py-3 ${FOCUS_RING}`}
    >
      <div className="relative h-5">
        {/* La pista es tan alta como la perilla y se llena, en el color de la
            interfaz, hasta el borde derecho de la perilla (8 px de margen a
            cada lado para que la perilla no sobresalga en los extremos). */}
        <span aria-hidden className="absolute inset-y-0 rounded-md bg-edge" style={{ left: -TRACK_BLEED, right: -TRACK_BLEED }} />
        <motion.span
          aria-hidden
          data-testid="effort-fill"
          className="absolute inset-y-0 box-content rounded-md bg-accent"
          // Arranca en el margen izquierdo y termina en el borde derecho de la perilla.
          style={{ left: -TRACK_BLEED, paddingRight: TRACK_BLEED + KNOB_WIDTH / 2 }}
          initial={false}
          animate={{ width: at(index) }}
          transition={reduceMotion ? { duration: 0 } : KNOB_TRANSITION}
        />
        {stops.map((variant, i) => (
          <button
            key={variant}
            type="button"
            tabIndex={-1}
            aria-hidden
            onClick={() => onChange(variant)}
            title={variantLabel(variant)}
            className="absolute top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
            style={{ left: at(i) }}
          >
            <span className={`h-1 w-1 rounded-full ${i <= index ? 'bg-surface/70' : 'bg-ink-faint'}`} />
          </button>
        ))}
        <motion.span
          aria-hidden
          data-testid="effort-knob"
          className="pointer-events-none absolute top-1/2 h-5 -translate-x-1/2 -translate-y-1/2 rounded-md bg-ink shadow-sm"
          style={{ width: KNOB_WIDTH }}
          initial={false}
          animate={{ left: at(index) }}
          transition={reduceMotion ? { duration: 0 } : KNOB_TRANSITION}
        />
      </div>
    </div>
  );
}
