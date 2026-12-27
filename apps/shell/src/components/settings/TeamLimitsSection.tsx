import { useState } from "react";

import {
  DEFAULT_AGENT_TEAM_PREFS,
  MAX_TEAM_STEPS,
  MAX_TEAM_TIMEOUT_SECONDS,
  MAX_TEAM_TOKENS,
  MIN_TEAM_STEPS,
  MIN_TEAM_TIMEOUT_SECONDS,
  MIN_TEAM_TOKENS,
  clampAgentTeamPrefs,
  loadAgentTeamPrefs,
  saveAgentTeamPrefs,
  type AgentTeamPrefs,
} from "../../app/agentTeamPrefs";
import { Button, Group, Row, Stepper, useSavedFlash } from "../ui/panel";

// El timeout se elige en minutos pero viaja en segundos al host
// (`timeout_seconds`): 1200 s por defecto son 20 min.
const MIN_TIMEOUT_MINUTES = Math.ceil(MIN_TEAM_TIMEOUT_SECONDS / 60);
const MAX_TIMEOUT_MINUTES = Math.floor(MAX_TEAM_TIMEOUT_SECONDS / 60);
const TOKENS_STEP = 256;

type Limits = Pick<AgentTeamPrefs, "maxSteps" | "maxTokens" | "timeoutSeconds">;

/**
 * Los límites con los que corre el Equipo de código: pasos, tokens y tiempo.
 * Viajan al host en cada corrida (`useAgentKernel`), así que tienen que verse.
 * Van en Modelos, debajo del Equipo. Se guardan al instante en
 * `daimon.agentTeam`.
 */
export function TeamLimitsSection() {
  const [prefs, setPrefs] = useState<AgentTeamPrefs>(() => loadAgentTeamPrefs());
  const [status, flashSaved] = useSavedFlash();

  /** Sobre lo guardado AHORA: Agentes escribe el mismo blob (quién escribe y quién revisa). */
  const update = (next: Partial<Limits>) => {
    const merged = clampAgentTeamPrefs({ ...loadAgentTeamPrefs(), ...next });
    saveAgentTeamPrefs(merged);
    setPrefs(merged);
    flashSaved();
  };

  const factory: Limits = {
    maxSteps: DEFAULT_AGENT_TEAM_PREFS.maxSteps,
    maxTokens: DEFAULT_AGENT_TEAM_PREFS.maxTokens,
    timeoutSeconds: DEFAULT_AGENT_TEAM_PREFS.timeoutSeconds,
  };
  const changed =
    prefs.maxSteps !== factory.maxSteps || prefs.maxTokens !== factory.maxTokens || prefs.timeoutSeconds !== factory.timeoutSeconds;

  return (
    <Group
      blocks
      label="Límites del equipo"
      help="Los topes de cada corrida del Editor: cuando llega a uno, la corrida se corta en vez de seguir gastando."
      hint={
        <span className="flex items-center justify-between gap-3">
          <span aria-live="polite">{status}</span>
          {changed && (
            <Button variant="secondary" onClick={() => update(factory)}>
              Restablecer
            </Button>
          )}
        </span>
      }
    >
      <Row title="Pasos máximos" help={`Cuántas acciones (leer, editar, correr un comando) puede hacer el agente en una corrida. Entre ${MIN_TEAM_STEPS} y ${MAX_TEAM_STEPS}.`}>
        <Stepper
          value={String(prefs.maxSteps)}
          decreaseLabel="Reducir pasos máximos"
          increaseLabel="Aumentar pasos máximos"
          onDecrease={() => update({ maxSteps: prefs.maxSteps - 1 })}
          onIncrease={() => update({ maxSteps: prefs.maxSteps + 1 })}
          edit={{ value: prefs.maxSteps, label: "Pasos máximos", onChange: (maxSteps) => update({ maxSteps }) }}
        />
      </Row>
      <Row title="Tokens máximos" help={`El tope de texto que puede escribir el modelo, medido en tokens. Entre ${MIN_TEAM_TOKENS} y ${MAX_TEAM_TOKENS}.`}>
        <Stepper
          value={String(prefs.maxTokens)}
          decreaseLabel="Reducir tokens máximos"
          increaseLabel="Aumentar tokens máximos"
          onDecrease={() => update({ maxTokens: prefs.maxTokens - TOKENS_STEP })}
          onIncrease={() => update({ maxTokens: prefs.maxTokens + TOKENS_STEP })}
          edit={{ value: prefs.maxTokens, label: "Tokens máximos", onChange: (maxTokens) => update({ maxTokens }) }}
        />
      </Row>
      <Row title="Tiempo máximo" help={`Cuánto puede durar una corrida antes de cortarse sola. Entre ${MIN_TIMEOUT_MINUTES} y ${MAX_TIMEOUT_MINUTES} minutos.`}>
        <Stepper
          value={`${Math.round(prefs.timeoutSeconds / 60)} min`}
          decreaseLabel="Reducir tiempo máximo"
          increaseLabel="Aumentar tiempo máximo"
          // Se elige en minutos enteros: el piso es un minuto, no los 30 s que admite el host.
          onDecrease={() => update({ timeoutSeconds: Math.max(60, prefs.timeoutSeconds - 60) })}
          onIncrease={() => update({ timeoutSeconds: prefs.timeoutSeconds + 60 })}
          edit={{
            value: Math.round(prefs.timeoutSeconds / 60),
            label: "Tiempo máximo, en minutos",
            onChange: (minutes) => update({ timeoutSeconds: Math.max(60, minutes * 60) }),
          }}
        />
      </Row>
    </Group>
  );
}
