import { Fragment } from "react";
import { IconArrowRight } from "@tabler/icons-react";
import { cuadroDibujo, splitCuadros, type Cuadro, type CuadroItem } from "@daimon/core";

import { AgentMarkdown } from "../editor/AgentMarkdown";

function Pasos({ items }: { items: CuadroItem[] }) {
  return (
    <div className="flex flex-wrap items-stretch gap-1.5">
      {items.map((item, index) => (
        <Fragment key={`${item.nombre}-${index}`}>
          {index > 0 && <IconArrowRight size={16} aria-hidden="true" className="self-center text-ink-faint" />}
          <div className="deck-block min-w-[6rem] rounded-lg px-3 py-2">
            <div className="font-medium text-ink">{item.nombre}</div>
            {item.nota && <div className="text-xs text-ink-muted">{item.nota}</div>}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Partes({ items }: { items: CuadroItem[] }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-1.5">
      {items.map((item, index) => (
        <div key={`${item.nombre}-${index}`} className="deck-block rounded-lg px-3 py-2">
          <div className="font-medium text-ink">{item.nombre}</div>
          {item.nota && <div className="text-xs text-ink-muted">{item.nota}</div>}
        </div>
      ))}
    </div>
  );
}

function Barras({ items }: { items: CuadroItem[] }) {
  const top = Math.max(...items.map((item) => item.valor ?? 0)) || 1;
  return (
    <div className="space-y-1.5">
      {items.map((item, index) => (
        <div key={`${item.nombre}-${index}`} className="grid grid-cols-[minmax(5rem,9rem)_1fr_auto] items-center gap-2">
          <span className="truncate text-ink">{item.nombre}</span>
          <span className="h-3 rounded-sm bg-edge/40">
            <span
              data-testid="cuadro-barra"
              className="block h-3 rounded-sm bg-sky-400/70"
              style={{ width: `${((item.valor ?? 0) / top) * 100}%` }}
            />
          </span>
          <span className="text-xs tabular-nums text-ink-muted">
            {(item.valor ?? 0).toLocaleString("es-AR", { maximumFractionDigits: 2 })}
            {item.nota ? ` ${item.nota}` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

export function CuadroCard({ data }: { data: Cuadro }) {
  const tipo = cuadroDibujo(data);
  const Dibujo = tipo === "pasos" ? Pasos : tipo === "partes" ? Partes : Barras;
  return (
    <figure aria-label={data.titulo} className="my-2 rounded-xl border border-edge px-4 py-3 whitespace-normal">
      <figcaption className="mb-2 font-medium text-ink">{data.titulo}</figcaption>
      <Dibujo items={data.items} />
      {data.definiciones.length > 0 && (
        <dl className="mt-3 space-y-1 border-t border-edge pt-2 text-xs">
          {data.definiciones.map((def, index) => (
            <div key={`${def.termino}-${index}`}>
              <dt className="inline font-medium text-ink">{def.termino}: </dt>
              <dd className="inline text-ink-muted">{def.significado}</dd>
            </div>
          ))}
        </dl>
      )}
    </figure>
  );
}

/**
 * El contenido de una respuesta, con formato y con sus cuadros dibujados en su lugar. Un cuadro sin cerrar se está
 * dibujando mientras `writing`; en una respuesta terminada es uno que se cortó.
 */
export function TextWithCuadros({ content, writing }: { content: string; writing?: boolean }) {
  return (
    <>
      {splitCuadros(content).map((part, index) => {
        if (part.kind === "cuadro") return <CuadroCard key={index} data={part.data} />;
        if (part.kind === "dibujando") {
          return (
            <span key={index} className="block text-xs text-ink-muted">
              {writing ? "Dibujando el cuadro…" : "El cuadro quedó sin terminar."}
            </span>
          );
        }
        const value = part.kind === "text" ? part.text : part.raw;
        return value.trim() ? <AgentMarkdown key={index} text={value} chat /> : null;
      })}
    </>
  );
}
