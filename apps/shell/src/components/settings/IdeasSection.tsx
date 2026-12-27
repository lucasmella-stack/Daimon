import { useEffect, useState } from "react";

import { logger } from "../../app/logger";
import { formatMinutes, stepMinutes } from "../../app/minuteSteps";
import { BRAKE_LIMITS, loadBrakes, saveBrakes, type ObserverBrakes } from "../../app/observer/policy";
import { getObserver, setObserver } from "../../app/observerApi";
import { setObserverEnabled } from "../../hooks/useObserver";
import { Group, Row, Stepper } from "../ui/panel";
import { Switch } from "../ui/Switch";
import { messageOf } from "../../app/errorText";

/**
 * Las Ideas, con lo demás que Daimon hace por su cuenta: si mira solo lo que hacés y cada cuánto.
 * Antes esto estaba en Modelos, lejos de los pensamientos y del horario. Con qué modelo piensa se sigue eligiendo en Modelos, con los demás.
 */
export function IdeasSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [brakes, setBrakes] = useState<ObserverBrakes>(loadBrakes);

  useEffect(() => {
    let alive = true;
    getObserver()
      .then((config) => {
        if (!alive) return;
        setEnabled(config.enabled);
        setObserverEnabled(config.enabled);
      })
      .catch((cause) => logger.warn("No se pudo leer el Observador:", cause));
    return () => {
      alive = false;
    };
  }, []);

  // Un host que no conoce al Observador no lo ofrece.
  if (enabled === null) return null;

  const toggle = async (next: boolean) => {
    try {
      // El modelo se pudo haber cambiado en Modelos mientras Ajustes estaba abierto: se guarda sobre lo último.
      const current = await getObserver();
      const saved = await setObserver(next, current.target, current.model);
      setEnabled(saved.enabled);
      // Los disparadores miran esto antes de pedir nada: prender o apagar rige en el momento.
      setObserverEnabled(saved.enabled);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, "no se pudo guardar"));
    }
  };
  const brake = (change: Partial<ObserverBrakes>) => setBrakes(saveBrakes({ ...brakes, ...change }));
  const typed = (key: keyof ObserverBrakes, label: string) => ({
    value: brakes[key],
    label,
    onChange: (minutes: number) => brake({ [key]: Math.min(BRAKE_LIMITS[key][1], Math.max(BRAKE_LIMITS[key][0], minutes)) }),
  });
  const step = (key: keyof ObserverBrakes, direction: 1 | -1) =>
    brake({ [key]: stepMinutes(brakes[key], direction, BRAKE_LIMITS[key][0], BRAKE_LIMITS[key][1]) });

  return (
    <Group label="Ideas" help="Con qué modelo piensa se elige en Cerebro → Modelos.">
      <Row
        title="Ideas por su cuenta"
        help="Prendido, mira lo que hacés en la app y te ofrece una idea con un globito. Apagado, sólo da ideas cuando se las pedís (Alt+I)."
        // Lo que no es explicación (un error al guardar) sigue a la vista.
        description={error ? `No se pudo guardar: ${error}` : undefined}
      >
        <Switch checked={enabled} onChange={(next) => void toggle(next)} aria-label="Que Daimon ofrezca ideas por su cuenta" />
      </Row>
      {enabled && (
        <>
          <Row title="Entre una idea y otra" help="Lo mínimo que espera antes de ofrecer otra.">
            <Stepper
              value={formatMinutes(brakes.cooldownMin)}
              decreaseLabel="Esperar menos entre ideas"
              increaseLabel="Esperar más entre ideas"
              onDecrease={() => step("cooldownMin", -1)}
              onIncrease={() => step("cooldownMin", 1)}
              edit={typed("cooldownMin", "Entre una idea y otra, en minutos")}
            />
          </Row>
          <Row title="Si te trabás" help="Cuánto rato en la misma pantalla sin avanzar hace que mire.">
            <Stepper
              value={formatMinutes(brakes.stuckMin)}
              decreaseLabel="Mirar antes si te trabás"
              increaseLabel="Mirar después si te trabás"
              onDecrease={() => step("stuckMin", -1)}
              onIncrease={() => step("stuckMin", 1)}
              edit={typed("stuckMin", "Si te trabás, en minutos")}
            />
          </Row>
        </>
      )}
    </Group>
  );
}
