import { useState } from "react";

import { MODULE_STATUS_LABEL, moduleDescription, moduleDetailRows } from "@daimon/core";

import { isModuleEnabled, isPromptModule } from "../../app/kernel/modules";
import type { KernelModule } from "../../app/kernel/types";
import { Button, Group, Row } from "../ui/panel";
import { Switch } from "../ui/Switch";
import { messageOf } from "../../app/errorText";

const STATUS_LABEL = MODULE_STATUS_LABEL;

export function StatusBadge({ status }: { status: KernelModule["status"] }) {
  const tone =
    status === "loaded"
      ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
      : status === "available" || status === "missing"
          ? "border-edge bg-field text-ink-soft"
          : "border-edge bg-field/50 text-ink-faint";
  return (
    <span className={`rounded-full border px-2 py-0.5 text-2xs font-semibold ${tone}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

/**
 * Detalle del módulo seleccionado en Módulos: cómo entra al turno, qué
 * cuesta, y el Switch que decide si el chat puede usarlo.
 */
export function ModuleDetail({
  module,
  onToggle,
  onClose,
  onRemove,
}: {
  module: KernelModule;
  onToggle: () => void;
  onClose: () => void;
  /** Borra el módulo; si falla, rechaza con el motivo. Sin esto no se ofrece borrar. */
  onRemove?: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const own = module.extra?.origin === "private";
  const remove = async () => {
    if (!onRemove) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await onRemove();
    } catch (err) {
      setRemoveError(messageOf(err, "No se pudo borrar."));
      setRemoving(false);
      setAsking(false);
    }
  };
  const prompt = isPromptModule(module);
  const enabled = isModuleEnabled(module);
  const description = moduleDescription(module);

  return (
    <Group label="Detalle del módulo">
      <Row title={module.domain} description={description}>
        <StatusBadge status={module.status} />
        {prompt && (
          <span className="rounded-full border border-edge bg-field px-2 py-0.5 text-2xs font-semibold text-ink-muted">
            prompt de agente
          </span>
        )}
        <Button variant="ghost" onClick={onClose} aria-label="Volver al cerebro">
          Cerrar
        </Button>
      </Row>

      {moduleDetailRows(module).map((row) => (
        <Row
          key={row.title}
          title={row.title}
          description={row.mono ? <span className="font-mono">{row.value}</span> : row.value}
        />
      ))}

      {!prompt && (
        <Row
          title="Encendido"
          description="Si está apagado, el chat nunca lo usa, aunque la pregunta lo nombre."
        >
          <Switch
            checked={enabled}
            onChange={onToggle}
            aria-label={enabled ? `Apagar ${module.name}` : `Encender ${module.name}`}
          />
        </Row>
      )}
      {onRemove && module.removable && (
        <Row
          title="Borrar"
          description={
            removeError ? (
              <span role="alert" className="text-red-400">
                {removeError}
              </span>
            ) : own ? (
              "Lo creaste vos: se borra del disco y no se puede recuperar."
            ) : (
              "Vino con Daimon: deja de listarse y de usarse, y se puede recuperar al pie de la lista."
            )
          }
        >
          {asking ? (
            <>
              <Button variant="danger" onClick={() => void remove()} disabled={removing}>
                {removing ? "Borrando…" : `Sí, borrar ${module.name}`}
              </Button>
              <Button variant="ghost" onClick={() => setAsking(false)} disabled={removing}>
                Cancelar
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setAsking(true)}>
              Borrar módulo
            </Button>
          )}
        </Row>
      )}
    </Group>
  );
}
