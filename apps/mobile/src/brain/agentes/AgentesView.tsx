import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  API_PROVIDERS,
  CHAT_ROUTE_LABELS,
  chatRouteOptions,
  connectionsOf,
  LOCAL_TARGET,
  MODEL_TAG_LABELS,
  MODEL_TAGS,
  modelRoute,
  parseSlotValue,
  providerTileState,
  slotOptions,
  slotValue,
  SUBSCRIPTION_CLIS,
  type BotsModel,
  type ChatRoute,
  type CliAgentStatus,
  type ModelTag,
  type ModelTagsState,
  type ObserverConfig,
  type PhoneStatus,
  type ProviderConnectionSummary,
  type ProviderTileState,
  type SlotOption,
} from "@daimon/core";
import { IconBulb, IconMessageCircle } from "@tabler/icons-react-native";


import { agentsClient, botsClient, fetchStatus, teamClient } from "../../bots/client";
import { Segmented, SelectKey } from "../../components/controls";
import { ModelLogo } from "../../components/ModelLogo";
import { BotsIcon } from "../../components/BotsIcon";
import { Retry } from "../../components/Retry";
import { SearchField } from "../../components/SearchField";
import { T } from "../../components/ui";
import { colors, ICON_STROKE, radius } from "../../theme";
import { LocalModels } from "./LocalModels";
import { GroupLabel, InfoText } from "./parts";

/** El color va en el punto, nunca en el texto (`STATE_DOT` del escritorio). */
const STATE_DOT: Record<ProviderTileState, string> = {
  "en uso": "#10b981",
  conectado: "#0ea5e9",
  "con problema": "#f59e0b",
  "sin conectar": "#94a3b8",
};

const MODES = [
  { value: "default", label: "Por defecto" },
  { value: "manual", label: "Manual" },
] as const;

const BOTS_ROUTES = [
  { value: "local", label: "Local" },
  { value: "cloud", label: "Nube" },
] as const;

/** Qué hace cada puesto, para su ayuda (`SLOT_HELP` del escritorio). */
const SLOT_HELP: Record<ModelTag, string> = {
  arquitecto: "Piensa el plan y revisa el trabajo cuando elegís el Equipo en el Editor. Conviene un modelo grande.",
  peon: "Escribe el código, paso a paso, siguiendo el plan del Arquitecto. Puede ser el modelo local.",
};

interface AgentsState {
  /** `null`: sin leer, o no se pudo; no se afirma «sin conectar» sin haberlo leído. */
  connections: ProviderConnectionSummary[] | null;
  models: Record<string, string[]>;
  tags: ModelTagsState | null;
  clis: CliAgentStatus[] | null;
  status: PhoneStatus | null;
  observer: ObserverConfig | null;
  bots: BotsModel | null;
}

function Dot({ color }: { color: string }) {
  return <View style={[styles.dot, { backgroundColor: color }]} />;
}

/** Un bloque del Equipo (los `Group blocks` del escritorio): ícono, nombre con su ayuda, detalle y control. */
function TeamRow({ icon, title, help, detail, children }: { icon: ReactNode; title: string; help: string; detail: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View accessibilityLabel={title} style={styles.block}>
      {/* Como el escritorio: el nombre a la izquierda y los controles a la derecha, en la misma línea
          mientras entren; si no, bajan. */}
      <View style={styles.blockRow}>
        <View style={styles.blockName}>
          {icon}
          <Pressable accessibilityRole="button" accessibilityHint="Qué es" onPress={() => setOpen((v) => !v)} style={styles.flex}>
            <T numberOfLines={1} style={styles.blockTitle}>
              {title}
            </T>
            <T numberOfLines={1} style={styles.blockDetail}>
              {detail}
            </T>
          </Pressable>
        </View>
        {children && <View style={styles.blockControls}>{children}</View>}
      </View>
      {open && <InfoText>{help}</InfoText>}
    </View>
  );
}

/**
 * Cerebro → Modelos (lo que era Agentes) en el teléfono, lo más fiel posible al escritorio: los modelos
 * locales, los proveedores, los CLIs por suscripción, el Equipo (Arquitecto y Peón con su
 * «Por defecto / Manual» y su modelo, Chat, Proactivo y Bots) y los límites. Conectar un proveedor
 * (con su clave), probarlo o borrarlo, instalar o probar un CLI, elegir un CLI como Peón y los límites
 * se hacen en la PC: los CLIs y los límites viven en esa ventana, no en el host.
 */
export function AgentesView({ embedded = false }: { embedded?: boolean } = {}) {
  // Dentro de Modelos va sin su propio desplazamiento: lo pone la pantalla que junta las dos.
  const Root = embedded ? View : ScrollView;
  const [state, setState] = useState<AgentsState>({ connections: null, models: {}, tags: null, clis: null, status: null, observer: null, bots: null });
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false);

  const refresh = useCallback(async () => {
    // Cada parte por su lado: un host sin CLIs (o sin Proactivo) no deja la pantalla vacía.
    const [connections, tags, clis, status, observer, bots] = await Promise.allSettled([
      agentsClient.connections(),
      agentsClient.tags(),
      agentsClient.clis(),
      fetchStatus(),
      teamClient.observer(),
      botsClient.fetchModel(),
    ]);
    const value = <V,>(result: PromiseSettledResult<V>): V | null => (result.status === "fulfilled" ? result.value : null);
    const list = value(connections);
    setUnread(list === null);
    // Los modelos de cada conexión con clave, como el escritorio: sin ellos, «Manual» sólo ofrece el de por defecto.
    const models: Record<string, string[]> = {};
    await Promise.all(
      (list ?? [])
        .filter((connection) => connection.api_key_configured)
        .map(async (connection) => {
          models[connection.id] = await teamClient.models(connection.id).catch((cause: unknown) => {
            console.warn(`Daimon: no se pudieron leer los modelos de ${connection.id}:`, cause);
            return [];
          });
        }),
    );
    const botsSettings = value(bots);
    setState({
      connections: list,
      models,
      tags: value(tags),
      clis: value(clis),
      status: value(status),
      observer: value(observer),
      bots: botsSettings ? modelRoute(botsSettings.model) : null,
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
    await refresh();
  };

  const connections = state.connections ?? [];
  const tags = state.tags?.tags ?? null;
  const modes = state.tags?.modes ?? null;
  const route = state.status?.chat_route ?? null;

  const providers = API_PROVIDERS.filter((provider) => provider.name.toLowerCase().includes(query.trim().toLowerCase()));
  const slotLabel = (option: SlotOption | null) => option?.label;
  const logoOf = (option: SlotOption | null) => (option && option.provider !== LOCAL_TARGET ? option.provider : null);

  return (
    <Root {...(embedded ? { style: styles.content } : { contentContainerStyle: styles.content })}>
      {message && (
        <T accessibilityLiveRegion="polite" style={styles.message} onPress={() => setMessage(null)}>
          {message}
        </T>
      )}

      <LocalModels />

      <GroupLabel label="Proveedores" help="Los servicios de nube que podés conectar con tu API key. En el teléfono se ve cómo está cada uno y se elige cuál usar; conectarlo, probarlo o borrarlo se hace en la PC." />
      {state.connections === null && <InfoText>{unread ? "No pude leer los proveedores de la PC." : "Leyendo los proveedores…"}</InfoText>}
      {unread && <Retry onPress={() => void refresh()} />}
      <SearchField value={query} onChange={setQuery} label="Buscar proveedor" style={styles.search} />
      {providers.length === 0 && <InfoText>Ningún proveedor coincide.</InfoText>}
      <View style={styles.grid}>
        {providers.map((provider) => {
          const own = connectionsOf(provider.id, connections);
          const tile = providerTileState(own);
          const usable = own.find((connection) => !connection.active && connection.api_key_configured);
          return (
            <View key={provider.id} style={styles.tile}>
              <ModelLogo provider={provider.id} size={20} />
              <View style={styles.flex}>
                <T numberOfLines={1} accessibilityLabel={state.connections !== null && tile === "sin conectar" ? `${provider.name}, sin conectar` : provider.name} style={styles.tileName}>
                  {provider.name}
                </T>
                {/* Casi todos están sin conectar: sólo se escribe lo que no es lo normal. */}
                {state.connections !== null && tile !== "sin conectar" && (
                  <View style={styles.stateRow}>
                    <Dot color={STATE_DOT[tile]} />
                    <T style={styles.tileState}>{tile}</T>
                  </View>
                )}
              </View>
              {tile !== "en uso" && usable && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Usar ${provider.name}`}
                  disabled={busy}
                  onPress={() => void run(() => agentsClient.activate(usable.id))}
                  style={[styles.key, busy && { opacity: 0.5 }]}
                >
                  <T style={styles.keyText}>Usar</T>
                </Pressable>
              )}
            </View>
          );
        })}
      </View>

      <GroupLabel label="Por suscripción" help="Programas de consola que usan tu cuenta de suscripción, sin API key. Instalarlos o probarlos se hace en la PC." />
      <View style={styles.grid}>
        {SUBSCRIPTION_CLIS.map((cli) => {
          const installed = state.clis?.find((item) => item.id === cli.id)?.installed ?? false;
          return (
            <View key={cli.id} style={styles.tile}>
              <ModelLogo provider={cli.id} size={20} />
              <View style={styles.flex}>
                <T numberOfLines={1} accessibilityLabel={state.clis !== null && !installed ? `${cli.name}, no instalado` : cli.name} style={styles.tileName}>
                  {cli.name}
                </T>
                {(state.clis === null || installed) && (
                  <View style={styles.stateRow}>
                    <Dot color={installed ? STATE_DOT["en uso"] : STATE_DOT["sin conectar"]} />
                    <T style={styles.tileState}>{installed ? "instalado" : "sin datos"}</T>
                  </View>
                )}
              </View>
            </View>
          );
        })}
      </View>

      <GroupLabel label="Equipo" help="Qué modelo hace cada trabajo. «Por defecto» lo elige Daimon; «Manual» lo elegís vos. Poner un CLI por suscripción como Peón o como revisor se hace en la PC." />
      <View style={styles.blocks}>
        {MODEL_TAGS.map((tag) => {
          const options = slotOptions(tag, connections, state.models, null, { onlyChosen: true });
          const held = tags?.[tag] ?? null;
          const value = slotValue(held);
          if (value && !options.some((option) => option.value === value) && held) {
            // Un modelo asignado que el catálogo no trae se muestra igual: es el que está en uso.
            const owner = connections.find((connection) => connection.id === held.target);
            options.push({ value, label: held.model ?? value, provider: owner?.provider ?? "" });
          }
          const chosen = options.find((option) => option.value === value) ?? null;
          // Sin modos del host (uno anterior) no hay «Por defecto»: todo es a mano.
          const manual = modes === null || modes[tag] === "manual";
          return (
            <TeamRow
              key={tag}
              icon={<ModelLogo provider={logoOf(chosen)} size={22} />}
              title={MODEL_TAG_LABELS[tag]}
              help={SLOT_HELP[tag]}
              detail={slotLabel(chosen) ?? (state.tags === null ? "El host no dijo qué modelo usa." : "Sin modelo asignado.")}
            >
              {manual && (
                <SelectKey
                  label={`Modelo de ${MODEL_TAG_LABELS[tag]}`}
                  value={value}
                  placeholder="Elegí un modelo"
                  disabled={busy}
                  options={options}
                  onChange={(next) => {
                    const { target, model } = parseSlotValue(next);
                    void run(() => teamClient.assign(tag, target, model));
                  }}
                />
              )}
              {modes !== null && (
                <Segmented
                  label={`Cómo se elige el ${MODEL_TAG_LABELS[tag]}`}
                  value={manual ? "manual" : "default"}
                  options={MODES}
                  disabled={busy}
                  onChange={(mode) => void run(() => teamClient.setMode(tag, mode))}
                />
              )}
            </TeamRow>
          );
        })}

        {route !== null && state.status && (
          <TeamRow
            icon={<IconMessageCircle size={22} color={colors.inkMuted} strokeWidth={1.5} />}
            title="Chat"
            help="Quién contesta en el chat: sólo el modelo de esta máquina, sólo la nube, o el local con la nube de respaldo."
            detail={CHAT_ROUTE_LABELS[route]}
          >
            <SelectKey
              label="Quién contesta el chat"
              value={route}
              disabled={busy}
              options={chatRouteOptions(state.status.local.status === "up", state.status.cloud.configured, route)}
              onChange={(mode) => void run(() => agentsClient.setChatRoute(mode as ChatRoute))}
            />
          </TeamRow>
        )}

        {state.observer && (
          <ProactivoRow observer={state.observer} connections={connections} models={state.models} busy={busy} run={run} />
        )}

        {state.bots !== null && (
          <TeamRow
            icon={<BotsIcon size={22} color={colors.inkMuted} />}
            title="Bots"
            help="El modelo de Mr. Bot Boss y con el que nace cada bot nuevo. Local no sale de esta máquina; Nube usa el proveedor activo."
            detail={state.bots === "local" ? "Modelo local" : "La nube activa"}
          >
            <Segmented
              label="Con qué modelo nacen los bots"
              value={state.bots}
              options={BOTS_ROUTES}
              disabled={busy}
              onChange={(next) => void run(() => botsClient.saveModel(next))}
            />
          </TeamRow>
        )}
      </View>

    </Root>
  );
}

/** El puesto «Proactivo» (`ObserverSlot` del escritorio): con qué modelo piensa las ideas. */
function ProactivoRow({
  observer,
  connections,
  models,
  busy,
  run,
}: {
  observer: ObserverConfig;
  connections: ProviderConnectionSummary[];
  models: Record<string, string[]>;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const usable = connections.filter((connection) => connection.api_key_configured);
  const options = slotOptions("arquitecto", usable, models, null);
  const cloud = observer.target !== LOCAL_TARGET;
  const value = cloud ? `${observer.target}/${observer.model ?? ""}` : LOCAL_TARGET;
  if (!options.some((option) => option.value === value)) options.push({ value, label: observer.model ?? value, provider: "" });
  const owner = cloud ? connections.find((connection) => connection.id === observer.target) : undefined;
  const provider = API_PROVIDERS.find((item) => item.id === owner?.provider)?.name ?? owner?.label ?? "un proveedor de nube";
  const detail =
    cloud && observer.available === false
      ? "La conexión elegida ya no está: piensa el modelo local."
      : cloud
        ? `El texto de lo que tenés abierto en la app se manda a ${provider}.`
        : "Modelo local";
  return (
    <TeamRow
      icon={<IconBulb size={22} color={colors.inkMuted} strokeWidth={1.5} />}
      title="Proactivo"
      help="El modelo que piensa las ideas que Daimon te ofrece. Si las ofrece solo y cada cuánto se elige en Ajustes → Proactividad, en la PC."
      detail={detail}
    >
      <SelectKey
        label="Con qué modelo piensa el Proactivo"
        value={value}
        disabled={busy}
        options={options}
        onChange={(next) => {
          const { target, model } = parseSlotValue(next);
          // Prendido o apagado se cambia en Ajustes: se guarda sobre lo último que tiene el host.
          void run(async () => {
            const current = await teamClient.observer();
            await teamClient.setObserver(current.enabled, target, model);
          });
        }}
      />
    </TeamRow>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: 12, paddingBottom: 32 },
  message: { fontSize: 12.5, lineHeight: 18, color: colors.inkSoft, backgroundColor: colors.raised, borderRadius: 8, padding: 10, marginBottom: 4 },
  search: { marginBottom: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // Las cajitas del escritorio: relleno apenas más claro, sin borde.
  tile: { width: "48.6%", flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.userBubble, borderRadius: 12, padding: 12 },
  tileName: { fontSize: 13.5, color: colors.ink },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
  tileState: { fontSize: 11.5, color: colors.inkFaint },
  dot: { width: 6, height: 6, borderRadius: 3 },
  key: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: radius.key, backgroundColor: colors.keycap },
  keyText: { fontSize: 12, color: colors.ink },
  blocks: { gap: 8 },
  block: { backgroundColor: colors.userBubble, borderRadius: 12, padding: 12, gap: 6 },
  blockRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  // Con un mínimo: si los controles no entran al lado, bajan a su propia línea en vez de aplastar el
  // nombre hasta una letra por renglón (el Peón con su modelo y su «Por defecto / Manual», 20/12).
  blockName: { flexDirection: "row", alignItems: "center", gap: 12, flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 150 },
  blockTitle: { fontSize: 14, color: colors.ink },
  blockDetail: { fontSize: 12, color: colors.inkMuted, marginTop: 2 },
  blockControls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, marginLeft: "auto" },
});
