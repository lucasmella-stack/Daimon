import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconActivityHeartbeat, IconKey, IconTrash } from "@tabler/icons-react";

import { announceChosenModels } from "../../app/chosenModels";
import { logger } from "../../app/logger";
import type { ApiKeyConfig } from "../../app/models";
import {
  activateProviderConnection,
  createProviderConnection,
  deleteProviderConnection,
  discoverProviderModels,
  connectOpenRouter,
  openRouterConnectCount,
  listProviderConnections,
  probeProviderConnection,
  setChosenModels,
  changeProviderApiKey,
  type ProviderConnection,
} from "../../app/providerConnectionsApi";
import type { ModelTag } from "../../app/modelTags";
import {
  assignModelTag,
  listModelTags,
  setModelTagEffort,
  setModelTagMode,
  type ModelTagAssignments,
  type ModelTagEfforts,
  type ModelTagMode,
  type ModelTagModes,
} from "../../app/modelTagsApi";
import { listCliAgents, type CliAgentStatus } from "../../app/cliAgentsApi";
import { API_PROVIDERS, isOwnTile, probeText, tileConnections, tileInfo } from "../../app/providers/catalog";
import { errorText } from "../../app/providers/apiKeyHints";
import { ProviderTiles, SubscriptionTiles } from "../providers/ProviderTiles";
import type { EscalationMode } from "../../hooks/useHost";
import { BotsModelSetting } from "../bots/BotsModelSetting";
import { MecanicoSection } from "../kernel/MecanicoSection";
import { ObserverSlot } from "./ObserverSlot";
import { TeamSlots } from "./TeamSlots";
import { ConfirmButton } from "../ui/ConfirmButton";
import { Group, Row } from "../ui/panel";
import { ModelChecklist } from "./ModelChecklist";
import { IconAction } from "../providers/IconAction";
import { PlugButton } from "../providers/PlugButton";
import { ApiKeyChangeForm, ProviderConnectForm } from "./ProviderConnectForm";
import { messageOf } from "../../app/errorText";

interface ApiKeySectionProps {
  /** Legacy browser keys are shown only so the user can remove them safely. */
  apiKeys: ApiKeyConfig;
  onUpdate: (keys: ApiKeyConfig) => void;
  onHostSynced?: () => void;
  /** Quién contesta el chat y qué hay disponible para contestarlo (la nube se deduce de las conexiones). */
  chatRoute?: { mode: EscalationMode | null; localReady: boolean; onChange: (mode: EscalationMode) => Promise<void> | void };
  /** Lo que va entre las cajitas y el Equipo: los motores de voz, oído y visión (Cerebro → Modelos). */
  beforeTeam?: ReactNode;
}



/**
 * Los proveedores y el equipo del Cerebro → Modelos.
 *
 * `ApiKeySection` administra las conexiones del host (crear, probar,
 * descubrir modelos, activar, borrar) y los dos puestos del equipo
 * (`TeamSlots`: Arquitecto y Peón, por defecto o a mano). Los
 * proveedores son cajitas con su logo (`ProviderTiles`): un clic abre el
 * proveedor, y conectar es pegar la key y un botón. Los CLIs por suscripción
 * van aparte, con su estado real (`SubscriptionTiles`).
 */
export function ApiKeySection({ apiKeys, onUpdate, onHostSynced, chatRoute, beforeTeam }: ApiKeySectionProps) {
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  /** El proveedor abierto. Arranca cerrado: abierto cuelga sobre las cajitas de abajo (24/11). */
  const [provider, setProvider] = useState<string | null>(null);
  const [clis, setClis] = useState<CliAgentStatus[] | null>(null);
  /** Asignaciones de puestos en vuelo. */
  const [assigning, setAssigning] = useState(0);
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  /** Con el proveedor ya conectado, la clave nueva va plegada en un ícono (16/12). */
  const [keyOpen, setKeyOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [tags, setTags] = useState<ModelTagAssignments | null>(null);
  /** El modo de cada puesto según el host; `null` si no lo dijo. */
  const [modes, setModes] = useState<ModelTagModes | null>(null);
  const [efforts, setEfforts] = useState<ModelTagEfforts | null>(null);
  const legacyCount = Object.values(apiKeys).filter((value) => value?.trim()).length;

  /**
   * Las conexiones y las etiquetas son dos llamadas independientes y se
   * resuelven por separado: que falle la nueva (`/tags`) no puede llevarse
   * puesta una respuesta buena de conexiones — la persona perdería la lista
   * entera con Usar/Probar/Modelos/Borrar por un endpoint que no es el que
   * está mirando. Sin etiquetas, el equipo dice que el host no informó el modelo.
   */
  const refresh = useCallback(async () => {
    const [listed, tagged] = await Promise.allSettled([listProviderConnections(), listModelTags()]);
    const problems: string[] = [];
    if (listed.status === "fulfilled") {
      setConnections(listed.value.connections);
    } else {
      problems.push(`No se pudieron listar las conexiones: ${errorText(listed.reason)}`);
    }
    if (tagged.status === "fulfilled") {
      setTags(tagged.value.tags);
      setModes(tagged.value.modes ?? null);
      setEfforts(tagged.value.efforts ?? null);
    } else {
      // null, no el mapa viejo: los chips no pueden afirmar dónde está una
      // etiqueta cuando el host no lo dijo.
      setTags(null);
      // Tampoco el modo: sin etiquetas, un "Por defecto" viejo sería otra afirmación sin respaldo.
      setModes(null);
      setEfforts(null);
      problems.push(`No se pudieron leer las etiquetas: ${errorText(tagged.reason)}`);
    }
    if (problems.length > 0) setMessage(problems.join(" "));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Qué CLIs por suscripción hay instalados. Si el host no lo dice, queda en
  // `null` y las cajitas muestran "sin datos": nunca se afirma un estado.
  useEffect(() => {
    let alive = true;
    listCliAgents()
      .then((result) => {
        if (alive) setClis(result.clis);
      })
      .catch((cause) => {
        logger.warn("No se pudo saber qué CLIs hay instalados:", cause);
        if (alive) setClis(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Los modelos de cada conexión se le piden a su API una vez: la cajita los
  // lista y los puestos del equipo los ofrecen. Si el catálogo falla, la
  // conexión queda con su modelo por defecto y nada más.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const connection of connections) {
      if (!connection.api_key_configured || asked.current.has(connection.id)) continue;
      asked.current.add(connection.id);
      void (async () => {
        try {
          const found = await discoverProviderModels(connection.id);
          setModels((current) => ({ ...current, [connection.id]: found.models }));
        } catch (cause) {
          logger.warn(`No se pudo traer el catálogo de ${connection.label}:`, cause);
        }
      })();
    }
  }, [connections]);

  const open = provider;
  // Un proveedor que no está en el catálogo (una conexión vieja) vive en Personalizado.
  // Una conexión personalizada tiene su propia cajita (`conn:<id>`, 16/12).
  const openInfo =
    open === null
      ? null
      : (tileInfo(open, connections) ?? (isOwnTile(open) ? null : (API_PROVIDERS.find((item) => item.id === "custom") ?? null)));
  const openConnections = openInfo ? tileConnections(openInfo.id, connections) : [];
  /** La conexión cuyas acciones van en la línea del nombre: la que está en uso o, si no, la primera. */
  const mainConnection = openConnections.find((connection) => connection.active) ?? openConnections[0] ?? null;

  /** Ya conectado: el formulario de otra clave queda plegado detrás de un ícono de la línea del nombre. */
  const keyFolded = openInfo !== null && !isOwnTile(openInfo.id) && openConnections.length > 0;
  /** Una conexión propia (SubQ, 18/12) no suma otra: su llave le cambia la clave a ella misma. */
  const ownKey = openInfo !== null && isOwnTile(openInfo.id);

  const changeKey = async (connection: ProviderConnection) => {
    setBusy("key");
    setMessage(null);
    try {
      await changeProviderApiKey(connection.id, apiKey.trim());
      setApiKey("");
      setKeyOpen(false);
      setMessage(`Clave de ${connection.label} cambiada.`);
      await refresh();
      // La que está en uso: el host ya cambió la nube; el resto de la app la relee.
      if (connection.active) onHostSynced?.();
    } catch (cause) {
      setMessage(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  const connectionActions = (connection: ProviderConnection) => (
    <>
      {(keyFolded || ownKey) && connection.id === mainConnection?.id && (
        <IconAction
          label={ownKey ? "Cambiar clave" : "Otra clave"}
          icon={<IconKey size={15} aria-hidden />}
          expanded={keyOpen}
          onClick={() => setKeyOpen((open) => !open)}
          className={keyOpen ? "bg-field text-ink" : "text-ink-faint hover:bg-field hover:text-ink"}
        />
      )}
      <PlugButton active={connection.active} disabled={busy !== null} onClick={() => void activate(connection)} />
      <IconAction
        label="Probar"
        icon={<IconActivityHeartbeat size={15} aria-hidden />}
        onClick={() => void runProbe(connection)}
        disabled={busy !== null}
      />
      <ConfirmButton
        label={<span className="sr-only">Borrar</span>}
        icon={<IconTrash size={14} />}
        question="¿Borrar esta conexión?"
        confirmLabel="Borrar"
        doneLabel="Borrada"
        onConfirm={() =>
          void deleteProviderConnection(connection.id)
            .then(refresh)
            // Borrar la que estaba en uso cambia la nube del resto de la app, igual que activar.
            .then(() => onHostSynced?.())
            .catch((cause) => setMessage(String(cause)))
        }
      />
    </>
  );

  const selectProvider = (id: string) => {
    setProvider(openInfo?.id === id ? null : id);
    setKeyOpen(false);
    setApiKey("");
    setLabel("");
    setBaseUrl("");
    setDefaultModel("");
  };

  /** Conectar a un clic: guarda la key en el host, la activa y trae sus modelos. */
  const addConnection = async () => {
    if (!openInfo) return;
    const custom = openInfo.id === "custom";
    if (!apiKey.trim() && !custom) return;
    setBusy("create");
    setMessage(null);
    try {
      const created = await createProviderConnection({
        provider: openInfo.id,
        label: label.trim() || undefined,
        api_key: apiKey.trim() || undefined,
        base_url: custom ? baseUrl.trim() : undefined,
        default_model: custom ? defaultModel.trim() : undefined,
      });
      await activateProviderConnection(created.id);
      setApiKey("");
      // Conectada, la clave vuelve a quedar plegada en su ícono.
      setKeyOpen(false);
      setLabel("");
      setBaseUrl("");
      setDefaultModel("");
      setMessage("Conectado: la credencial quedó en el host y ya se usa en Chat y Editor.");
      // Los modelos se traen en el mismo gesto; si el catálogo falla, la conexión queda igual.
      // Anotada como ya pedida: si no, el efecto de arriba la vuelve a pedir tras el refresh.
      asked.current.add(created.id);
      try {
        const found = await discoverProviderModels(created.id);
        setModels((current) => ({ ...current, [created.id]: found.models }));
      } catch (cause) {
        setMessage(`Conectado, pero no se pudo traer el catálogo: ${errorText(cause)}`);
      }
      await refresh();
      onHostSynced?.();
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo guardar la conexión"));
    } finally {
      setBusy(null);
    }
  };

  /**
   * Esperando que la persona acepte en el navegador. Guarda cuántas conexiones había terminado el
   * host al empezar: con OpenRouter ya conectado, «tiene key» no dice si ésta terminó.
   */
  const [awaitingAccount, setAwaitingAccount] = useState<number | null>(null);

  /** Conectar OpenRouter con la cuenta: el host abre el navegador y guarda la key a la vuelta. */
  const connectWithAccount = async () => {
    setBusy("account");
    setMessage(null);
    try {
      const started = await connectOpenRouter();
      setAwaitingAccount(started.completed);
      setMessage(
        started.opened
          ? "Se abrió OpenRouter en el navegador. Iniciá sesión, aceptá y volvé a Daimon."
          : `No se pudo abrir el navegador. Abrí esta dirección para seguir: ${started.authorize_url}`,
      );
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo empezar la conexión con OpenRouter"));
    } finally {
      setBusy(null);
    }
  };

  // Sin temporizador: WebKitGTK los congela con la ventana tapada, y la persona vuelve con un foco.
  useEffect(() => {
    if (awaitingAccount === null) return;
    let alive = true;
    const onFocus = () => {
      void openRouterConnectCount()
        .then(async ({ completed }) => {
          if (!alive || completed <= awaitingAccount) return;
          setAwaitingAccount(null);
          await refresh();
          setMessage("OpenRouter quedó conectado: sus modelos gratis ya salen en los selectores.");
          onHostSynced?.();
        })
        // Se reintenta en el próximo foco; queda en el log por qué no se pudo confirmar.
        .catch((err: unknown) => logger.warn("OpenRouter: no se pudo confirmar la conexión", err));
    };
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [awaitingAccount, onHostSynced, refresh]);

  const [probed, setProbed] = useState<{ provider: string; text: string } | null>(null);

  const runProbe = async (connection: ProviderConnection) => {
    setBusy(`probe:${connection.id}`);
    try {
      const result = await probeProviderConnection(connection.id);
      setProbed({ provider: connection.provider, text: probeText(result) });
      await refresh();
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo probar"));
    } finally {
      setBusy(null);
    }
  };

  const activate = async (connection: ProviderConnection) => {
    setBusy(`activate:${connection.id}`);
    try {
      await activateProviderConnection(connection.id);
      await refresh();
      onHostSynced?.();
      setMessage(`${connection.label} es ahora la conexión activa.`);
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo activar"));
    } finally {
      setBusy(null);
    }
  };

  /** Los modelos tildados de una conexión: se guardan en el host y los selectores muestran ésos. */
  const choose = async (connection: ProviderConnection, chosen: string[]) => {
    // Al toque en la lista; si el host no lo guarda, vuelve a lo que tenía.
    setConnections((current) => current.map((c) => (c.id === connection.id ? { ...c, chosen_models: chosen } : c)));
    try {
      const saved = await setChosenModels(connection.id, chosen);
      setConnections((current) => current.map((c) => (c.id === connection.id ? { ...c, ...saved } : c)));
      onHostSynced?.();
      announceChosenModels();
    } catch (cause) {
      setConnections((current) => current.map((c) => (c.id === connection.id ? connection : c)));
      setMessage(`No se pudieron guardar los modelos elegidos: ${errorText(cause)}`);
    }
  };

  /** Un puesto del equipo apunta a un modelo: la etiqueta vive en el host. */
  // Con su propio "ocupado": asignar un puesto no bloquea conectar un proveedor.
  const assignSlot = async (tag: ModelTag, target: string, model: string | null) => {
    setAssigning((count) => count + 1);
    try {
      const result = await assignModelTag(tag, target, model ?? undefined);
      setTags(result.tags);
      setModes(result.modes ?? null);
      setEfforts(result.efforts ?? null);
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo asignar el modelo"));
    } finally {
      setAssigning((count) => count - 1);
    }
  };

  /** "Por defecto" o "Manual": lo guarda y lo resuelve el host. */
  const changeMode = async (tag: ModelTag, mode: ModelTagMode) => {
    setAssigning((count) => count + 1);
    try {
      const result = await setModelTagMode(tag, mode);
      setTags(result.tags);
      setModes(result.modes ?? null);
      setEfforts(result.efforts ?? null);
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo cambiar el modo del puesto"));
    } finally {
      setAssigning((count) => count - 1);
    }
  };

  /** Con qué esfuerzo razona un puesto: lo guarda el host, con el modelo del puesto. */
  const changeEffort = async (tag: ModelTag, variant: string | null) => {
    setAssigning((count) => count + 1);
    try {
      const result = await setModelTagEffort(tag, variant);
      setEfforts(result.efforts ?? null);
    } catch (cause) {
      setMessage(messageOf(cause, "No se pudo cambiar el esfuerzo del puesto"));
    } finally {
      setAssigning((count) => count - 1);
    }
  };

  return (
    <>
      <ProviderTiles
        connections={connections}
        selected={openInfo?.id ?? null}
        onSelect={selectProvider}
        actions={mainConnection ? connectionActions(mainConnection) : undefined}
      >
        {openInfo && (
          <>
            {/* Una conexión con su propia cajita ya está conectada: no lleva el formulario. */}
            {!isOwnTile(openInfo.id) && (!keyFolded || keyOpen) && (
              <ProviderConnectForm
                info={openInfo}
                draft={{ apiKey, label, baseUrl, defaultModel }}
                onDraft={(patch) => {
                  if (patch.apiKey !== undefined) setApiKey(patch.apiKey);
                  if (patch.label !== undefined) setLabel(patch.label);
                  if (patch.baseUrl !== undefined) setBaseUrl(patch.baseUrl);
                  if (patch.defaultModel !== undefined) setDefaultModel(patch.defaultModel);
                }}
                saving={busy === "create"}
                disabled={busy !== null}
                onConnect={() => void addConnection()}
                onAccountConnect={openInfo.id === "openrouter" ? () => void connectWithAccount() : undefined}
              />
            )}

            {ownKey && keyOpen && mainConnection && (
              <ApiKeyChangeForm
                name={mainConnection.label}
                value={apiKey}
                onChange={setApiKey}
                saving={busy === "key"}
                onSave={() => void changeKey(mainConnection)}
              />
            )}

            {/* Sólo las conexiones de más: la principal tiene sus acciones en la línea del nombre. */}
            {openConnections
              .filter((connection) => connection.id !== mainConnection?.id)
              .map((connection) => (
                <div key={connection.id} data-connection={connection.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-xs text-ink">{connection.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">{connectionActions(connection)}</span>
                </div>
              ))}
            {/* Todos los modelos de cada conexión con su tilde (16/12). */}
            {openConnections
              .filter((connection) => (models[connection.id] ?? []).length > 0)
              .map((connection) => (
                <ModelChecklist
                  key={`modelos-${connection.id}`}
                  provider={openConnections.length > 1 ? connection.label : openInfo.name}
                  providerId={connection.provider}
                  models={models[connection.id] ?? []}
                  chosen={connection.chosen_models ?? []}
                  onChange={(chosen) => void choose(connection, chosen)}
                />
              ))}
          </>
        )}
      </ProviderTiles>

      {message && <p className="px-4 text-xs text-ink-muted">{message}</p>}
      {/* Es de un proveedor: abierto otro, se leía como si fuera de ése. */}
      {probed && probed.provider === openInfo?.id && <p className="px-4 text-xs text-ink-muted">{probed.text}</p>}

      {legacyCount > 0 && (
        <Group label="Claves antiguas">
          <Row
            title={`Quedan ${legacyCount} claves del formato antiguo en este navegador.`}
            description="Ya no se usan para conectar."
          >
            <ConfirmButton
              label="Retirarlas del navegador"
              question="¿Retirar las claves del formato antiguo?"
              confirmLabel="Retirar"
              doneLabel="Retiradas"
              onConfirm={() => onUpdate({})}
              onUndo={() => onUpdate(apiKeys)}
            />
          </Row>
        </Group>
      )}

      <SubscriptionTiles clis={clis} />

      {beforeTeam}

      <TeamSlots
        connections={connections}
        modelsByConnection={models}
        clis={clis}
        tags={tags}
        modes={modes}
        efforts={efforts}
        disabled={assigning > 0}
        onAssign={assignSlot}
        onMode={changeMode}
        onEffort={changeEffort}
        chat={chatRoute && { ...chatRoute, cloudReady: connections.some((connection) => connection.active) }}
      >
        <ObserverSlot connections={connections} modelsByConnection={models} />
        <BotsModelSetting />
        {/* La última fila del Equipo: quién repara y adapta la PC. */}
        <MecanicoSection />
      </TeamSlots>
    </>
  );
}
