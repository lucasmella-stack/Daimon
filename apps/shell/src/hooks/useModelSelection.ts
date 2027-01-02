import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";

import { syncHostCloudProvider } from "../app/cloudHost";
import { cloudBrand, withProviderModels } from "../app/providerModels";
import { useProviderModels } from "./useProviderModels";
import {
  DEFAULT_CLOUD_MODEL_ID,
  availableModels,
  availableModelsForProvider,
  catalogWithKeys,
  localCatalogEntries,
  modelById,
  modelProviderById,
  resolveProviderModel,
  servedLocalModel,
  silentLocalModel,
} from "../app/models";
import type { ApiKeyConfig, ChatModelOption } from "../app/models";
import type { DaimonSettings } from "../app/settingsTypes";
import type { ChatRoutingMode } from "../app/chat/payload";
import { DEFAULT_CHAT_MODEL } from "./useChat";
import type { HostState } from "./useHost";
import { readProgramSelected, saveProgramSelected } from "../app/programChoice";
import { logger } from '../app/logger';

function policyToModelMode(mode: string | undefined): ChatRoutingMode | null {
  if (mode === "cloud_always") return "cloud";
  // "hybrid" se retiró (26/9/2026): un host.json viejo que lo diga es local.
  if (mode === "local_only" || mode === "ask" || mode === "hybrid") return "local";
  return null;
}

function modelModeToPolicyMode(mode: ChatRoutingMode) {
  return mode === 'cloud' ? 'cloud_always' : 'local_only';
}

function isApiKeyProvider(value: string | null | undefined): value is keyof ApiKeyConfig {
  return (
    value === 'openrouter'
    || value === 'anthropic'
    || value === 'openai'
    || value === 'gemini'
    || value === 'dashscope'
    || value === 'deepseek'
    || value === 'xiaomi'
    || value === 'zhipu'
  );
}

interface UseModelSelectionOptions {
  settings: DaimonSettings;
  setSettings: Dispatch<SetStateAction<DaimonSettings>>;
  host: HostState;
}

export interface ModelSelectionApi {
  /** Full roster (locked entries included) for Settings. */
  chatModels: ChatModelOption[];
  /** Models the pickers can actually offer right now. */
  selectableModels: ChatModelOption[];
  selectedLocalModelId: string;
  selectedCloudModelId: string;
  modelMode: ChatRoutingMode;
  /** Model shown as active in the UI for the current mode. */
  activeModelId: string;
  /** Model sent as the OpenAI-compatible `model` field. */
  requestModelId: string;
  canUseRemoteModels: boolean;
  cloudStatusText: string;
  handleSelectLocalModel: (id: string) => void;
  handleSelectCloudModel: (id: string) => void;
  handleSelectModel: (id: string) => void;
  handleModeChange: (mode: ChatRoutingMode) => void;
}

/**
 * Switchable model roster + local/cloud mode, kept in sync with the
 * host policy: cloud tiers unlock by local keys or by the already-configured
 * host provider, and manual choices win over the host's defaults.
 */
export function useModelSelection({ settings, setSettings, host }: UseModelSelectionOptions): ModelSelectionApi {
  const remoteSyncAppliedRef = useRef(false);
  const manualCloudSelectionRef = useRef(false);

  // `setMode` y `refresh` son `useCallback` estables dentro de `useHost`, pero
  // el objeto `host` se recrea en cada render (y se actualiza en cada poll de
  // salud). Desestructurarlos deja que los efectos de abajo dependan de las
  // funciones y no del objeto entero: si dependieran de `host`, cada poll
  // volvería a disparar el sync de cloud contra el host.
  const { setMode: setHostMode, refresh: refreshHost } = host;

  // El modelo local es el que el host dice que sirve, no el del catálogo: llama.cpp
  // contesta con lo que tiene cargado, se pida el id que se pida.
  const team = host.health?.local_team;
  // Sin equipo local, el alias que el host leyó de llama-server (Qwen, Gemma…).
  const servedAlias = team?.ready ? team.primary : host.health?.local_model?.ready ? host.health.local_model.served : null;
  const served = servedAlias ? servedLocalModel(servedAlias) : null;
  const silent = team && !team.ready ? silentLocalModel(team.primary) : null;
  // Con el catálogo Local del host (llama-server + Ollama) los modelos locales salen
  // de ahí; sin él, el único local del catálogo fijo con el nombre que sirve el host.
  const hostLocal = host.localModels && host.localModels.models.length > 0 ? host.localModels : null;
  const switchingTo = hostLocal?.switch?.state === 'switching' ? hostLocal.switch.to : null;
  const fixedCatalog = catalogWithKeys(DEFAULT_CHAT_MODEL, settings.apiKeys);
  const catalog = hostLocal
    ? [...localCatalogEntries(hostLocal.models, hostLocal.switch, hostLocal.code_model ?? null, hostLocal.parts ?? []), ...fixedCatalog.filter((m) => m.provider !== 'local')]
    : fixedCatalog;
  const baseChatModels = catalog.map((model) => {
    if (hostLocal) return model;
    if (model.provider !== 'local') return model;
    if (served) {
      return {
        ...model,
        label: served.label,
        brand: served.brand,
        description: `${served.name} servido por llama.cpp, con el kernel de Daimon, los módulos del Cerebro y un auxiliar local para respuestas sencillas.`,
      };
    }
    if (silent) {
      return {
        ...model,
        label: silent.label,
        brand: silent.brand,
        description: `${silent.name} no está encendido, o todavía está cargando.`,
      };
    }
    return model;
  });
  const hostCloudModelId = host.cloud?.model ?? host.health?.cloud_model ?? DEFAULT_CLOUD_MODEL_ID;
  const hostCloudProviderKey = isApiKeyProvider(host.cloud?.provider) ? host.cloud.provider : undefined;
  const hostCloudReady = host.cloud
    ? Boolean(host.cloud.configured && host.cloud.keyConfigured && host.cloud.provider && host.cloud.model)
    : Boolean(host.health?.cloud_configured ?? host.health?.cloud_backend);
  const providerModels = useProviderModels(hostCloudReady, host.cloud?.provider ?? undefined);
  let chatModels = hostCloudReady
    ? baseChatModels.map((m) => (
        m.provider === 'cloud'
        && (m.id === hostCloudModelId || (hostCloudProviderKey && m.requiredKey === hostCloudProviderKey))
          ? { ...m, locked: false }
          : m
      ))
    : baseChatModels;
  // Del proveedor activo, lo que su API ofrece hoy (no la tabla escrita a mano).
  chatModels = withProviderModels(chatModels, providerModels, cloudBrand(host.cloud?.provider), hostCloudProviderKey);
  if (hostCloudReady && !chatModels.some((model) => model.id === hostCloudModelId)) {
    chatModels = [
      ...chatModels,
      {
        id: hostCloudModelId,
        label: hostCloudModelId,
        provider: "cloud",
        brand: cloudBrand(host.cloud?.provider),
        locked: false,
        description: `Modelo activo de ${host.cloud?.provider ?? "la conexión cloud"}.`,
        tier: "standard",
      },
    ];
  }
  const usableModels = availableModels(chatModels);
  const localModelOptions = availableModelsForProvider(chatModels, 'local');
  const cloudModelOptions = availableModelsForProvider(chatModels, 'cloud');
  const hasUnlockedRemoteModels = cloudModelOptions.length > 0;
  const canUseRemoteModels = hasUnlockedRemoteModels && hostCloudReady;
  const selectableModels = canUseRemoteModels
    ? usableModels
    : localModelOptions;
  const legacyProvider = modelProviderById(chatModels, settings.chatModel);
  const legacyLocalModel = legacyProvider === 'local' ? settings.chatModel : undefined;
  const legacyCloudModel = legacyProvider === 'cloud' ? settings.chatModel : undefined;
  // El local elegido es el que el host tiene activo (o al que está cambiando): elegir
  // otro es pedirle el cambio, no una preferencia que el host podría no cumplir.
  const hostActiveLocal = switchingTo ?? hostLocal?.active ?? null;
  const selectedLocalModelId = hostActiveLocal ?? resolveProviderModel(
    chatModels,
    settings.localModel ?? legacyLocalModel,
    DEFAULT_CHAT_MODEL,
    'local',
  );
  const selectedCloudModelId = resolveProviderModel(
    chatModels,
    settings.cloudModel ?? legacyCloudModel ?? hostCloudModelId,
    hostCloudModelId,
    'cloud',
  );
  const selectedCloudModel = modelById(chatModels, selectedCloudModelId);
  const selectedCloudProviderKey = selectedCloudModel?.requiredKey;
  const selectedCloudApiKey = selectedCloudProviderKey
    ? settings.apiKeys[selectedCloudProviderKey]?.trim()
    : undefined;
  const hostModelMode = policyToModelMode(host.policy?.mode);
  const modelMode = canUseRemoteModels ? hostModelMode ?? settings.modelMode ?? 'local' : 'local';
  const activeModelId = modelMode === 'cloud' ? selectedCloudModelId : selectedLocalModelId;
  const requestModelId = modelMode === 'local' ? selectedLocalModelId : selectedCloudModelId;
  const cloudStatusText = host.cloud
    ? `${host.cloud.provider ?? 'cloud'} · ${host.cloud.model ?? selectedCloudModelId} · ${
        host.cloud.keyConfigured ? 'key activa' : 'sin key'
      }`
    : hostCloudReady
      ? `cloud · ${hostCloudModelId}`
      : 'cloud no configurada';

  // El Chat y el Editor comparten el modelo; un programa (Claude Code) que había quedado elegido en el
  // Editor se suelta al elegir un modelo, así el Editor arranca con el último que se usó.
  const releaseProgram = () => {
    if (readProgramSelected()) saveProgramSelected(null);
  };
  const handleSelectLocalModel = (id: string) => {
    releaseProgram();
    setSettings((s) => ({ ...s, localModel: id, chatModel: id }));
    if (hostLocal && id !== hostLocal.active) {
      void host.selectLocalModel(id).then((error) => {
        if (error) console.warn(`[daimon] no se pudo cambiar el modelo local a ${id}: ${error}`);
      });
    }
  };
  const handleSelectCloudModel = (id: string) => {
    manualCloudSelectionRef.current = true;
    releaseProgram();
    setSettings((s) => ({ ...s, cloudModel: id, chatModel: id }));
  };
  const handleSelectModel = (id: string) => {
    if (modelProviderById(chatModels, id) === 'cloud') {
      handleSelectCloudModel(id);
      return;
    }
    handleSelectLocalModel(id);
  };
  const handleModeChange = (mode: ChatRoutingMode) => {
    remoteSyncAppliedRef.current = true;
    if (mode !== 'local' && !canUseRemoteModels) {
      setSettings((s) => ({ ...s, modelMode: 'local' }));
      void setHostMode('local_only');
      return;
    }
    setSettings((s) => ({ ...s, modelMode: mode }));
    void setHostMode(modelModeToPolicyMode(mode));
  };

  // Remote models disappeared (key removed, host offline) → force local.
  useEffect(() => {
    if (canUseRemoteModels || modelMode === 'local') return;
    setSettings((s) => ({ ...s, modelMode: 'local' }));
    void setHostMode('local_only');
  }, [canUseRemoteModels, setHostMode, modelMode, setSettings]);

  // Push the locally-configured cloud provider/key to the host so escalation
  // works; a manual selection may override whatever the host already has.
  useEffect(() => {
    if (!selectedCloudProviderKey || !selectedCloudApiKey || !host.online) return;
    const hostHasActiveCloud = Boolean(host.cloud?.configured && host.cloud?.keyConfigured);
    const providerMatches = host.cloud?.provider === selectedCloudProviderKey;
    const modelMatches = host.cloud?.model === selectedCloudModelId;
    if (hostHasActiveCloud && !providerMatches && !manualCloudSelectionRef.current) return;
    if (host.cloud?.configured && providerMatches && modelMatches) {
      manualCloudSelectionRef.current = false;
      return;
    }
    void syncHostCloudProvider(selectedCloudProviderKey, selectedCloudApiKey, {
      model: selectedCloudModelId,
    })
      .then(() => refreshHost())
      .catch((cause: unknown) => logger.warn('No se pudo pasarle al host el modelo de la nube elegido:', cause))
      .finally(() => {
        manualCloudSelectionRef.current = false;
      });
  }, [
    host.cloud?.configured,
    host.cloud?.keyConfigured,
    host.cloud?.model,
    host.cloud?.provider,
    host.online,
    refreshHost,
    selectedCloudApiKey,
    selectedCloudModelId,
    selectedCloudProviderKey,
  ]);

  // First time remote becomes usable: adopt whichever side — saved settings vs
  // host policy — already made a non-local choice. Nada elige la nube solo.
  useEffect(() => {
    if (remoteSyncAppliedRef.current || !canUseRemoteModels || !host.online) return;
    const savedMode = settings.modelMode ?? 'local';
    const currentHostMode = policyToModelMode(host.policy?.mode);
    if (savedMode !== 'local') {
      remoteSyncAppliedRef.current = true;
      if (currentHostMode !== savedMode) void setHostMode(modelModeToPolicyMode(savedMode));
      return;
    }
    if (currentHostMode && currentHostMode !== 'local') {
      remoteSyncAppliedRef.current = true;
      setSettings((s) => ({ ...s, modelMode: currentHostMode }));
      return;
    }
    remoteSyncAppliedRef.current = true;
  }, [canUseRemoteModels, host.online, host.policy?.mode, setHostMode, setSettings, settings.modelMode]);

  return {
    chatModels,
    selectableModels,
    selectedLocalModelId,
    selectedCloudModelId,
    modelMode,
    activeModelId,
    requestModelId,
    canUseRemoteModels,
    cloudStatusText,
    handleSelectLocalModel,
    handleSelectCloudModel,
    handleSelectModel,
    handleModeChange,
  };
}
