import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import type { Bot, BotChanges, BotDraft, BotModelCatalog, BotsListing, BotsSettings } from "@daimon/core";
import { savedSetting } from "@daimon/core";

import { botsClient } from "./client";
import { useBotNotices } from "./useBotNotices";
import { repeat } from "../relay/repeat";

/** Cada cuánto se vuelve a mirar la lista: lo que pasó en el escritorio aparece solo. */
const LIST_POLL_MS = 20_000;

export interface BotsState {
  /** `null` mientras carga; `false` si el host no respondió. */
  available: boolean | null;
  listError: string | null;
  bots: Bot[];
  archived: Bot[];
  /** Fichas que Daimon propuso y esperan confirmación. */
  drafts: BotDraft[];
  creator: BotsListing["creator"] | null;
  /** El modelo y el esfuerzo generales (los de Mr. Bot Boss); `null` si el host no contestó. */
  settings: BotsSettings | null;
  /** Los modelos que se le pueden elegir a un bot. */
  catalog: BotModelCatalog | null;
  refresh: () => Promise<void>;
  /** Crea el bot de la ficha y devuelve su id, o `null` si no se pudo. */
  confirmDraft: (draftId: string) => Promise<string | null>;
  discardDraft: (draftId: string) => Promise<void>;
  /** Guarda cambios en un bot. Devuelve el motivo si el host los rechazó, o `null`. */
  updateBot: (botId: string, changes: BotChanges) => Promise<string | null>;
  archive: (botId: string) => Promise<void>;
  restore: (botId: string) => Promise<void>;
  /** Borra un bot para siempre, con su charla: no tiene vuelta atrás. Devuelve si se borró (el motivo queda en `listError`). */
  remove: (botId: string) => Promise<boolean>;
  setSettings: (next: BotsSettings) => Promise<void>;
  /** Relee los modelos (al abrir un selector: pudo sumarse una conexión en la PC). */
  refreshCatalog: () => void;
  /** Abrir una charla la marca leída: el punto de "nuevo" se va en el teléfono y en la PC. */
  markRead: (threadId: string) => Promise<void>;
  /** Un cambio que llegó por la charla (el bot se editó, Daimon propuso una ficha). */
  applyBot: (bot: Bot) => void;
  applyDraft: (draft: BotDraft) => void;
}

const BotsContext = createContext<BotsState | null>(null);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Los bots del host, para toda la app. El host es el dueño: acá vive sólo lo que
 * las pantallas necesitan mientras miran, y se relee al volver a la app.
 */
export function BotsProvider({ children }: { children: ReactNode }) {
  const [listing, setListing] = useState<BotsListing | null>(null);
  useBotNotices(listing?.bots ?? null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [settings, setSettingsState] = useState<BotsSettings | null>(null);
  const [generalSetting] = useState(() => savedSetting<BotsSettings>(setSettingsState));
  /** El último cambio de cada bot: la respuesta de uno anterior, si llega después, no lo pisa. */
  const lastChange = useRef(new Map<string, number>());
  const [catalog, setCatalog] = useState<BotModelCatalog | null>(null);

  // El modelo de los bots: si su primera lectura falla (la PC todavía no contestaba), se vuelve a pedir al
  // tocar el selector y en cada refresco. Antes quedaba en null para siempre y el selector, trabado.
  const settingsRef = useRef<BotsSettings | null>(null);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  // Uno a la vez: al arrancar lo piden el refresco y el catálogo juntos.
  const modelLoading = useRef(false);
  const loadModel = useCallback(() => {
    if (modelLoading.current) return;
    modelLoading.current = true;
    generalSetting
      .read(() => botsClient.fetchModel())
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer el modelo de los bots:", cause))
      .finally(() => {
        modelLoading.current = false;
      });
  }, [generalSetting]);

  const refreshCatalog = useCallback(() => {
    if (settingsRef.current === null) loadModel();
    botsClient
      .fetchModels()
      .then(setCatalog)
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer el catálogo de modelos de los bots:", cause));
  }, [loadModel]);

  const refresh = useCallback(async () => {
    if (settingsRef.current === null) loadModel();
    try {
      const next = await botsClient.fetchBots();
      setListing(next);
      setAvailable(true);
      setListError(null);
    } catch (error) {
      // Un corte al refrescar no apaga lo que ya se estaba viendo.
      setAvailable((current) => current === true);
      setListError(messageOf(error));
    }
  }, [loadModel]);

  useEffect(() => {
    void refresh();
    refreshCatalog();
    const stop = repeat(refresh, LIST_POLL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      stop();
      subscription.remove();
    };
  }, [refresh, refreshCatalog]);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      try {
        const result = await action();
        setListError(null);
        return result;
      } catch (error) {
        setListError(messageOf(error));
        return null;
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const value = useMemo<BotsState>(() => {
    const all = listing?.bots ?? [];
    return {
      available,
      listError,
      bots: all.filter((bot) => !bot.archived),
      archived: all.filter((bot) => bot.archived),
      drafts: listing?.drafts ?? [],
      creator: listing?.creator ?? null,
      settings,
      catalog,
      refresh,
      refreshCatalog,
      confirmDraft: async (draftId) => (await run(() => botsClient.confirmDraft(draftId)))?.id ?? null,
      discardDraft: async (draftId) => void (await run(() => botsClient.discardDraft(draftId))),
      updateBot: async (botId, changes) => {
        // Optimista: la pantalla muestra el cambio ya, así un segundo cambio rápido
        // (otro esfuerzo tras otro modelo) parte de lo elegido y no de lo viejo.
        const previous = listing?.bots.find((b) => b.id === botId);
        const apply = (next: Bot) =>
          setListing((current) => current && { ...current, bots: current.bots.map((b) => (b.id === next.id ? next : b)) });
        if (previous) apply({ ...previous, ...changes });
        const change = (lastChange.current.get(botId) ?? 0) + 1;
        lastChange.current.set(botId, change);
        const latest = () => lastChange.current.get(botId) === change;
        try {
          const saved = await botsClient.updateBot(botId, changes);
          if (latest()) apply(saved);
          return null;
        } catch (error) {
          if (previous && latest()) apply(previous);
          return messageOf(error);
        }
      },
      markRead: async (threadId) => {
        const known = [...(listing?.bots ?? []), listing?.creator].find((item) => item?.id === threadId);
        if (!known?.unread) return;
        // Optimista: el punto se va apenas se abre; si el host no contesta, vuelve con la próxima lectura.
        setListing(
          (current) =>
            current && {
              ...current,
              creator: current.creator.id === threadId ? { ...current.creator, unread: 0 } : current.creator,
              bots: current.bots.map((b) => (b.id === threadId ? { ...b, unread: 0 } : b)),
            },
        );
        try {
          await botsClient.markRead(threadId);
        } catch {
          // Sin conexión: la marca vuelve sola al releer la lista.
        }
      },
      archive: async (botId) => void (await run(() => botsClient.archiveBot(botId))),
      restore: async (botId) => void (await run(() => botsClient.restoreBot(botId))),
      remove: async (botId) => (await run(() => botsClient.deleteBot(botId, { computer: true }))) !== null,
      setSettings: async (next) => {
        const { error, replaced } = await generalSetting.save(next, () => botsClient.saveModel(next.model, next.effort));
        if (error === null) return;
        if (replaced) console.warn("Daimon: no se guardó un modelo de los bots que ya se había cambiado por otro:", error);
        else setListError(messageOf(error));
      },
      applyBot: (bot) =>
        setListing((current) => current && { ...current, bots: current.bots.map((b) => (b.id === bot.id ? bot : b)) }),
      applyDraft: (draft) =>
        setListing((current) =>
          current && !current.drafts.some((d) => d.id === draft.id)
            ? { ...current, drafts: [...current.drafts, draft] }
            : current,
        ),
    };
  }, [available, catalog, generalSetting, listError, listing, refresh, refreshCatalog, run, settings]);

  return <BotsContext.Provider value={value}>{children}</BotsContext.Provider>;
}

export function useBots(): BotsState {
  const value = useContext(BotsContext);
  if (!value) throw new Error("useBots se usa dentro de <BotsProvider>");
  return value;
}
