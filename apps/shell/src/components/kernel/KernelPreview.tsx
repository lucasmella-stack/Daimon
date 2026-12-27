import type { ReactNode } from "react";
import { IconChevronRight } from "@tabler/icons-react";

import { KERNEL_HELP as HELP, kernelStatusLabel, MODULE_FRIENDLY_NAMES as FRIENDLY } from "@daimon/core";

import { moduleRows, type PointerAvailability } from "../../app/kernel/content";
import type { KernelContent, KernelModule } from "../../app/kernel/types";
import { DeckFigure, DeckPanel } from "./DeckPanel";
import { moduleIconById } from "./moduleIcon";

/**
 * El tablero del Kernel en dos tarjetas grandes: a la izquierda el **estado** del
 * motor, a la derecha **lo que sabe**; cada una con su cifra arriba y el detalle abajo, que se
 * despliega. Antes eran tres columnas (Siempre / Cuando hace falta / Estado) con todo abierto.
 * El botón «Probar» se fue el 24/11: no era práctico y corregía por coincidencia literal.
 */
export function KernelPreview({
  content,
  modules,
  tokens,
  online,
  engine = null,
}: {
  content: KernelContent | null | undefined;
  modules: KernelModule[];
  /** Tokens aproximados del corpus del kernel, o `null` si el host no lo sabe. */
  tokens: number | null;
  /** Si el motor contesta: es lo primero que dice la tarjeta «Estado». */
  online: boolean;
  /** Los datos del motor (`EngineCard`): van desplegables en la tarjeta «Estado». */
  engine?: ReactNode;
}) {
  const estado = (loaded: boolean) => (
    <DeckPanel title="Estado" help={HELP.engine}>
      <EngineStatus online={online} loaded={loaded} />
      {engine && <Detail title="Detalle del motor">{engine}</Detail>}
    </DeckPanel>
  );
  if (!content) {
    return (
      <div className="grid content-start gap-2 lg:grid-cols-2">
        {engine && estado(false)}
        <DeckPanel title="Lo que sabe" help={`${HELP.always} ${HELP.onDemand}`}>
          <p className="px-4 pb-4 text-sm text-ink-muted">
            El host no manda lo que sabe el kernel (versión vieja o sin corpora/kernel.json).
          </p>
        </DeckPanel>
      </div>
    );
  }
  const facts = content.sections.reduce((sum, section) => sum + section.facts.length, 0);
  const rows = moduleRows(content, modules);
  const fixed = rows.filter((row) => row.availability === "precargado");
  const onDemand = rows.filter((row) => row.availability !== "precargado");
  const installed = onDemand.filter((row) => row.availability !== "no instalado").length;
  return (
    <div data-kernel-deck className="grid content-start gap-2 lg:min-h-0 lg:flex-1 lg:grid-cols-2">
      {estado(true)}
      <DeckPanel title="Lo que sabe" help={`${HELP.always} ${HELP.onDemand}`}>
        <DeckFigure>
          {facts} hechos
          <span className="text-sm text-ink-muted"> · {fixed.length + installed} módulos activos</span>
          {tokens !== null && <span className="text-xs text-ink-faint"> · {tokens.toLocaleString()} tokens</span>}
        </DeckFigure>
        <div className="flex min-h-0 flex-col divide-y divide-edge/60 overflow-y-auto border-t border-edge/60">
          {content.sections.map((section) => (
            <Detail key={section.title} title={section.title} count={section.facts.length}>
              <ul className="space-y-2 px-4 pb-3 pl-10">
                {section.facts.map((fact) => (
                  <li key={fact.key} className="text-sm">
                    <span className="text-ink">{fact.value}</span>
                    <span className="text-ink-muted"> — </span>
                    <span className="text-ink-muted">{fact.is}</span>
                  </li>
                ))}
              </ul>
            </Detail>
          ))}
          {fixed.length > 0 && (
            <Detail title="Módulos que van siempre" count={fixed.length}>
              <ModuleChips label="Módulos que van siempre" rows={fixed} />
            </Detail>
          )}
          <Detail title="Módulos a pedido" count={installed}>
            <ModuleChips label="Módulos a pedido" rows={onDemand} />
          </Detail>
        </div>
      </DeckPanel>
    </div>
  );
}

/** Una fila que se despliega: el detalle de una tarjeta queda cerrado hasta que se lo pide. */
function Detail({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <details data-kernel-detail className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm text-ink hover:bg-field">
        <IconChevronRight size={14} className="shrink-0 text-ink-faint transition group-open:rotate-90" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== undefined && <span className="text-xs text-ink-faint tabular-nums">{count}</span>}
      </summary>
      {children}
    </details>
  );
}

/** Cómo se pinta cada módulo según su estado: el color va en el ícono, el texto queda igual. */
const BADGE_ICON: Record<PointerAvailability, string> = {
  precargado: "text-emerald-500",
  texto: "text-ink-muted",
  apagado: "text-ink-faint",
  "no instalado": "text-amber-500",
};

/**
 * Los módulos como etiquetas con su ícono, en una rejilla de columnas iguales que ocupa todo el
 * ancho del panel (antes eran nombres sueltos, amontonados a la izquierda).
 */
function ModuleChips({
  label,
  rows,
}: {
  label: string;
  rows: ReturnType<typeof moduleRows>;
}) {
  return (
    <ul aria-label={label} className="grid auto-rows-fr grid-cols-2 gap-1.5 p-3 xl:grid-cols-3">
      {rows.map((row) => {
        const Icon = moduleIconById(row.id);
        const off = row.availability === "apagado" || row.availability === "no instalado";
        return (
          <li
            key={row.id}
            data-module-badge={row.availability}
            className="flex min-w-0 items-center gap-1.5 rounded-md border border-edge/60 px-2 py-1 text-xs"
            title={[row.id, row.description, row.availability].filter(Boolean).join(" · ")}
          >
            <Icon size={14} stroke={1.75} aria-hidden className={`shrink-0 ${BADGE_ICON[row.availability]}`} />
            <span className={`min-w-0 truncate ${off ? "text-ink-muted" : "text-ink"}`}>{FRIENDLY[row.id] ?? row.id}</span>
            {/* La etiqueta va sólo en el que se sale de lo común: apagado o sin instalar. */}
            {off && <span className="ml-auto shrink-0 text-2xs text-ink-faint">{row.availability}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** Lo primero del panel «Estado»: si el kernel está andando, en una línea y con su color. */
function EngineStatus({ online, loaded }: { online: boolean; loaded: boolean }) {
  const { ok, label } = kernelStatusLabel(online, loaded);
  return (
    <DeckFigure>
      <span data-kernel-status={ok ? "ok" : "fail"} className="flex items-center gap-2">
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
        {label}
      </span>
    </DeckFigure>
  );
}
