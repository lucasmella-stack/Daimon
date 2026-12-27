import { formatMinutes, stepMinutes } from "../../app/minuteSteps";
import type { DaimonSettings } from "../../app/settingsTypes";
import { Button, Row, Stepper } from "../ui/panel";
import { Switch } from "../ui/Switch";
import { ProposalTypesSection } from "./ProposalTypesSection";

const MIN_INTERVAL_MINUTES = 5;
// Hasta 4 horas.
const MAX_INTERVAL_MINUTES = 240;
const MIN_TTL_SECONDS = 10;
const MAX_TTL_SECONDS = 180;
const TTL_STEP_SECONDS = 5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Proactive-thoughts rows: idle interval, sphere-question TTL, proposal types
 * and manual triggers. Sin grupo propio: Ajustes lo monta en el paso
 * "Proactividad". Los disparos manuales son para probar mientras se
 * desarrolla: en la app instalada no se muestran.
 */
export function ProactiveSection({
  settings,
  onUpdateSettings,
  onTriggerProactive,
}: {
  settings: DaimonSettings;
  onUpdateSettings: (s: DaimonSettings) => void;
  onTriggerProactive: (t: "joke" | "question" | "task") => void;
}) {
  const idleMinutes = Math.round(settings.proactiveInterval / 60);
  const setIdleMinutes = (minutes: number) => onUpdateSettings({ ...settings, proactiveInterval: minutes * 60 });
  return (
    <>
      <Row
        title="Pensamientos proactivos"
        help="Te habla solo cuando pasa un rato sin que toques nada."
      >
        <Switch
          checked={settings.proactiveEnabled}
          onChange={() =>
            onUpdateSettings({ ...settings, proactiveEnabled: !settings.proactiveEnabled })
          }
          aria-label="Activar pensamientos proactivos"
        />
      </Row>

      {settings.proactiveEnabled && (
        <>
          <Row
            title="Tiempo de inactividad"
            help={`Cuánto rato sin tocar nada antes de que hable solo: entre ${MIN_INTERVAL_MINUTES} minutos y ${formatMinutes(MAX_INTERVAL_MINUTES)}.`}
          >
            <Stepper
              value={formatMinutes(idleMinutes)}
              decreaseLabel="Reducir tiempo de inactividad"
              increaseLabel="Aumentar tiempo de inactividad"
              onDecrease={() => setIdleMinutes(stepMinutes(idleMinutes, -1, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES))}
              onIncrease={() => setIdleMinutes(stepMinutes(idleMinutes, 1, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES))}
              edit={{
                value: idleMinutes,
                label: "Tiempo de inactividad, en minutos",
                onChange: (minutes) => setIdleMinutes(clamp(minutes, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES)),
              }}
            />
          </Row>

          <Row
            title="Duración de la pregunta en la pantallita"
            help="Mientras haya una pregunta activa no se genera otra. Si no contestás, desaparece sola."
          >
            <Stepper
              value={`${settings.proactiveNotificationTtl}s`}
              decreaseLabel="Reducir duración de la pregunta"
              increaseLabel="Aumentar duración de la pregunta"
              edit={{
                value: settings.proactiveNotificationTtl,
                label: "Duración de la pregunta, en segundos",
                onChange: (seconds) =>
                  onUpdateSettings({ ...settings, proactiveNotificationTtl: clamp(seconds, MIN_TTL_SECONDS, MAX_TTL_SECONDS) }),
              }}
              onDecrease={() =>
                onUpdateSettings({
                  ...settings,
                  proactiveNotificationTtl: clamp(
                    settings.proactiveNotificationTtl - TTL_STEP_SECONDS,
                    MIN_TTL_SECONDS,
                    MAX_TTL_SECONDS,
                  ),
                })
              }
              onIncrease={() =>
                onUpdateSettings({
                  ...settings,
                  proactiveNotificationTtl: clamp(
                    settings.proactiveNotificationTtl + TTL_STEP_SECONDS,
                    MIN_TTL_SECONDS,
                    MAX_TTL_SECONDS,
                  ),
                })
              }
            />
          </Row>

          <ProposalTypesSection settings={settings} onUpdateSettings={onUpdateSettings} />
        </>
      )}

      {import.meta.env.DEV && (
        <>
          <Row
            title="Simular de forma inmediata"
            help="Dispara un pensamiento ahora, sin esperar la inactividad."
          />
          <Row title="Pregunta">
            <Button onClick={() => onTriggerProactive("question")}>Disparar</Button>
          </Row>
          <Row title="Chiste">
            <Button onClick={() => onTriggerProactive("joke")}>Disparar</Button>
          </Row>
          <Row title="Tarea">
            <Button onClick={() => onTriggerProactive("task")}>Disparar</Button>
          </Row>
        </>
      )}
    </>
  );
}
