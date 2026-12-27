import { useState } from "react";
import { IconMessageCircle } from "@tabler/icons-react";

import {
  loadAgentTeamPrefs,
  saveAgentTeamPrefs,
  type AgentTeamPrefs,
} from "../../app/agentTeamPrefs";
import type { AgentWriter } from "../../app/agentModels";
import { CHAT_ROUTE_LABELS, chatRouteOptions } from "../../app/chatRoute";
import { DEFAULT_VARIANT } from "../../app/effort";
import type { CliAgentStatus } from "../../app/cliAgentsApi";
import { MODEL_TAGS, MODEL_TAG_LABELS, type ModelTag } from "../../app/modelTags";
import type { ModelTagAssignments, ModelTagEfforts, ModelTagMode, ModelTagModes } from "../../app/modelTagsApi";
import type { ProviderConnection } from "../../app/providerConnectionsApi";
import { API_PROVIDERS, SUBSCRIPTION_CLIS, TEAM_CLIS } from "../../app/providers/catalog";
import {
  CLI_LABELS,
  CLI_QWEN_REVIEW,
  parseSlotValue,
  slotOptions,
  slotValue,
  type SlotOption,
} from "../../app/teamSlots";
import type { EscalationMode } from "../../hooks/useHost";
import { useModelVariants } from "../../hooks/useModelVariants";
import { EffortPicker } from "../composer/EffortSelect";
import { ProviderLogo } from "../providers/ProviderLogo";
import { Segmented } from "../ui/Segmented";
import { Select } from "../ui/Select";
import { HelpHint } from "../ui/HelpHint";
import { Group } from "../ui/panel";

/**
 * El puesto "Chat": quién contesta una conversación (la política de ruteo del
 * host). No es una etiqueta como el Arquitecto y el Peón, que son del Equipo
 * de código, pero se elige en el mismo lugar: es la misma pregunta.
 */
export interface ChatRouteSlot {
  /** `null` = el host no informó la política. */
  mode: EscalationMode | null;
  localReady: boolean;
  cloudReady: boolean;
  onChange: (mode: EscalationMode) => Promise<void> | void;
}

const MODES: { value: ModelTagMode; label: string }[] = [
  { value: "default", label: "Por defecto" },
  { value: "manual", label: "Manual" },
];

/**
 * El Equipo: Arquitecto y Peón. Cada puesto va "Por defecto" (nube arriba, local
 * abajo: lo resuelve el host, que también guarda el modo) o "Manual", donde se elige cualquier modelo que
 * trae la API de un proveedor conectado, el local o un CLI por suscripción.
 *
 * Un modelo es una etiqueta del host (`onAssign`); un CLI cambia quién escribe o
 * quién revisa (`daimon.agentTeam`), que es lo que el host entiende por separado.
 */
export function TeamSlots({
  connections,
  modelsByConnection,
  clis,
  tags,
  modes,
  efforts,
  disabled,
  onAssign,
  onMode,
  onEffort,
  chat,
  children,
}: {
  connections: ProviderConnection[];
  modelsByConnection: Record<string, string[]>;
  clis: CliAgentStatus[] | null;
  /** `null` = el host no dijo dónde está cada etiqueta. */
  tags: ModelTagAssignments | null;
  /** El modo de cada puesto según el host; `null` = no lo dijo (host anterior a los modos). */
  modes: ModelTagModes | null;
  /** El esfuerzo de cada puesto según el host; sin él (host anterior) no se ofrece. */
  efforts?: ModelTagEfforts | null;
  disabled: boolean;
  onAssign: (tag: ModelTag, target: string, model: string | null) => Promise<void> | void;
  onMode: (tag: ModelTag, mode: ModelTagMode) => Promise<void> | void;
  /** `null` vuelve a Default. */
  onEffort?: (tag: ModelTag, variant: string | null) => Promise<void> | void;
  /** El tercer puesto: quién contesta el chat. Sin él (el host no informó la política) no se dibuja. */
  chat?: ChatRouteSlot;
  /** Un puesto más al final del grupo (el Observador), con su propia lógica. */
  children?: React.ReactNode;
}) {
  const [prefs, setPrefs] = useState<AgentTeamPrefs>(() => loadAgentTeamPrefs());

  /** Sobre lo guardado AHORA, no sobre el estado de este componente: otra pestaña puede haber escrito el mismo blob. */
  const update = (next: Partial<AgentTeamPrefs>) => {
    const merged = { ...loadAgentTeamPrefs(), ...next };
    saveAgentTeamPrefs(merged);
    setPrefs(loadAgentTeamPrefs());
  };

  const current = { arquitecto: tags?.arquitecto ?? null, peon: tags?.peon ?? null };

  const setMode = (tag: ModelTag, mode: ModelTagMode) => {
    // Con un pedido al host en vuelo no se manda otro encima.
    if (disabled) return;
    // "Por defecto" también suelta el CLI: escribe y revisa el nativo.
    if (mode === "default") update(tag === "peon" ? { writerAgent: "native-coder" } : { qwenReview: false });
    void onMode(tag, mode);
  };

  const choose = (tag: ModelTag, value: string) => {
    if (value.startsWith("cli:")) {
      update(tag === "peon" ? { writerAgent: value.slice(4) as AgentWriter } : { qwenReview: true });
      return;
    }
    update(tag === "peon" ? { writerAgent: "native-coder" } : { qwenReview: false });
    const { target, model } = parseSlotValue(value);
    void onAssign(tag, target, model);
  };

  return (
    <Group blocks label="Equipo" help="Qué modelo hace cada trabajo. «Por defecto» lo elige Daimon; «Manual» lo elegís vos.">
      {MODEL_TAGS.map((tag) => {
        const options = slotOptions(tag, connections, modelsByConnection, clis, { onlyChosen: true });
        const cli =
          tag === "peon"
            ? prefs.writerAgent !== "native-coder"
              ? `cli:${prefs.writerAgent}`
              : null
            : prefs.qwenReview
              ? CLI_QWEN_REVIEW
              : null;
        const value = cli ?? slotValue(current[tag]);
        // Un modelo asignado que el catálogo no trae (el de arranque de un preset,
        // uno retirado) se muestra igual: es el que está en uso.
        const held = current[tag];
        if (value && !options.some((option) => option.value === value)) {
          if (cli) {
            // Un CLI elegido que ya no está en el host: es un CLI, no el modelo de la etiqueta.
            const id = cli === CLI_QWEN_REVIEW ? "opencode-qwen" : cli.slice(4);
            options.push({ value, label: `${CLI_LABELS[id] ?? id} (no instalado)`, provider: id });
          } else if (held) {
            const owner = connections.find((connection) => connection.id === held.target);
            options.push({ value, label: held.model ?? value, provider: owner?.provider ?? "" });
          }
        }
        const chosen = options.find((option) => option.value === value) ?? null;
        // Un CLI es siempre una elección a mano, diga lo que diga el modo de la etiqueta.
        // Sin modos del host (uno anterior) no hay "Por defecto" que ofrecer: todo es a mano.
        const manual = cli !== null || modes === null || modes[tag] === "manual";
        return (
          <div
            key={tag}
            role="group"
            aria-label={MODEL_TAG_LABELS[tag]}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <SlotLogo option={chosen} />
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm text-ink">
                  {MODEL_TAG_LABELS[tag]}
                  <HelpHint label={MODEL_TAG_LABELS[tag]}>{SLOT_HELP[tag]}</HelpHint>
                </p>
                <p className="truncate text-xs text-ink-muted">
                  {chosen?.label ?? (tags === null ? "El host no dijo qué modelo usa." : "Sin modelo asignado.")}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {/* Con qué esfuerzo razona el puesto: el del modelo de la etiqueta, no el de un programa. */}
              {efforts && onEffort && cli === null && held?.model && (
                <SlotEffort
                  model={held.model}
                  value={efforts[tag]}
                  onChange={(variant) => {
                    if (!disabled) void onEffort(tag, variant);
                  }}
                />
              )}
              {manual && (
                <Select
                  size="sm"
                  aria-label={`Modelo de ${MODEL_TAG_LABELS[tag]}`}
                  value={value}
                  placeholder="Elegí un modelo"
                  disabled={disabled}
                  options={options.map((option) => ({ value: option.value, label: option.label }))}
                  onChange={(next) => choose(tag, next)}
                />
              )}
              {modes !== null && (
                <Segmented
                  size="sm"
                  aria-label={`Cómo se elige el ${MODEL_TAG_LABELS[tag]}`}
                  value={manual ? "manual" : "default"}
                  options={MODES}
                  onChange={(mode) => setMode(tag, mode)}
                />
              )}
            </div>
          </div>
        );
      })}
      {chat && chat.mode !== null && (
        <div role="group" aria-label="Chat" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <IconMessageCircle size={22} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm text-ink">
                Chat
                <HelpHint label="Chat">Quién contesta en el chat: sólo el modelo de esta máquina, sólo la nube, o el local con la nube de respaldo.</HelpHint>
              </p>
              <p className="truncate text-xs text-ink-muted">{CHAT_ROUTE_LABELS[chat.mode]}</p>
            </div>
          </div>
          <Select
            size="sm"
            aria-label="Quién contesta el chat"
            value={chat.mode}
            options={chatRouteOptions(chat.localReady, chat.cloudReady, chat.mode)}
            onChange={(mode) => void chat.onChange(mode)}
          />
        </div>
      )}
      {children}
    </Group>
  );
}

/** Qué hace cada puesto, para el cartelito de ayuda. */
const SLOT_HELP: Record<ModelTag, string> = {
  arquitecto: "Piensa el plan y revisa el trabajo cuando elegís el Equipo en el Editor. Conviene un modelo grande.",
  peon: "Escribe el código, paso a paso, siguiendo el plan del Arquitecto. Puede ser el modelo local.",
};

/** El logo del proveedor (o del CLI) del modelo elegido; el local lleva el ícono de Daimon. */
function SlotLogo({ option }: { option: SlotOption | null }) {
  const info =
    API_PROVIDERS.find((provider) => provider.id === option?.provider) ??
    [...SUBSCRIPTION_CLIS, ...TEAM_CLIS].find((cli) => cli.id === option?.provider);
  if (info) return <ProviderLogo provider={info} size={22} />;
  return <img src="/icons/daimon-icon-192.png" alt="" width={22} height={22} className="shrink-0 rounded" />;
}

/**
 * El esfuerzo de un puesto, como el que va al lado del modelo en el chat. Las paradas son las que
 * ese modelo tiene de verdad (las dice el host); uno que no razona con niveles no muestra nada.
 */
function SlotEffort({
  model,
  value,
  onChange,
}: {
  model: string;
  value: string | null;
  onChange: (variant: string | null) => void;
}) {
  const variants = useModelVariants(model);
  return (
    <EffortPicker
      variants={variants}
      value={value ?? DEFAULT_VARIANT}
      onChange={(variant) => onChange(variant === DEFAULT_VARIANT ? null : variant)}
    />
  );
}
