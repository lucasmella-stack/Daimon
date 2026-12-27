import { useEffect, useState } from "react";

import { IconTool } from "@tabler/icons-react";

import { logger } from "../../app/logger";
import { elegirCuidador, getCuidador, type TrajeCuidador } from "../../app/trajeApi";
import { Segmented } from "../ui/Segmented";

/**
 * Cerebro → Modelos, la última fila del Equipo: el mecánico de la PC, el que repara los motores y adapta el
 * sistema al hardware. Nube, Local o Nadie, y nada más (la sección del traje con
 * la nube, los papeles, el historial y las propuestas no servía para nada). Con «Nadie»
 * no se repara nada solo (`mecanico_apagado` en el traje).
 */
export function MecanicoSection() {
  const [mecanico, setMecanico] = useState<TrajeCuidador | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    getCuidador()
      .then((r) => vivo && setMecanico(r.modelo))
      .catch((err: unknown) => {
        // Antes la fila desaparecía sin decir nada: no se sabía si había mecánico o si falló la lectura.
        logger.warn("Mecánico: no se pudo leer", err);
        if (vivo) setError("No se pudo leer el mecánico.");
      });
    return () => {
      vivo = false;
    };
  }, []);

  const cambiar = (modelo: TrajeCuidador) => {
    const anterior = mecanico;
    setMecanico(modelo);
    setError(null);
    elegirCuidador(modelo)
      .then((r) => setMecanico(r.modelo))
      .catch((err: unknown) => {
        logger.warn("Mecánico: no se pudo guardar", err);
        // No quedó guardado: el control vuelve a decir lo que el host tiene.
        setMecanico(anterior);
        setError("No se pudo guardar.");
      });
  };

  if (!mecanico) {
    return error ? (
      <p role="alert" className="px-4 py-3 text-sm text-ink-muted">
        {error}
      </p>
    ) : null;
  }
  return (
    <div role="group" aria-label="Mecánico" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <IconTool size={22} className="shrink-0 text-ink-muted" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm text-ink">Mecánico</p>
          {error && <p className="truncate text-xs text-ink-muted">{error}</p>}
        </div>
      </div>
      <Segmented<TrajeCuidador>
        value={mecanico}
        options={[
          { value: "nube", label: "Nube" },
          { value: "local", label: "Local" },
          { value: "ninguno", label: "Nadie" },
        ]}
        onChange={cambiar}
        variant="radio"
        size="sm"
        aria-label="Quién es el mecánico"
      />
    </div>
  );
}
