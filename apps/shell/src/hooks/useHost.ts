import { useCallback, useEffect, useMemo, useState } from "react";

import type { LocalModelPart } from "../app/models.js";
import { fetchJson } from "../app/http.js";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints.js";
import { messageOf } from "../app/errorText";
import { useLastSeen } from "./useLastSeen";

export type EscalationMode = "local_only" | "cloud_always" | "ask";
export type SporeTier = "A" | "B" | "C";

export interface HostHardware {
  gpu_name: string | null;
  vram_gb: number;
  ram_gb: number;
  cpu_cores: number;
  free_disk_gb: number;
  has_cuda: boolean;
}

export interface HostHealth {
  status: string;
  hardware: HostHardware;
  local_backend: string;
  local_backend_status: string;
  local_team?: { ready: boolean; primary: string; helper: string; mode: string; speculation: boolean } | null;
  /** Lo que sirve llama-server de verdad (su alias), haya o no equipo local. */
  local_model?: { ready: boolean; served: string | null } | null;
  cloud_backend: string | null;
  cloud_model?: string | null;
  cloud_configured?: boolean;
}

/** Un modelo del selector Local: el de llama-server o uno de Ollama (`ollama/<tag>`). */
export interface HostLocalModel {
  id: string;
  label: string;
  provider: "llama-server" | "ollama";
  active: boolean;
  ready: boolean;
  loaded: boolean;
  vision: boolean | null;
  context: number | null;
  size_bytes: number | null;
  size_vram_bytes: number | null;
  family: string | null;
}

/** El cambio de modelo local: sólo uno en memoria, así que cambiar de proveedor tarda. */
export interface HostLocalSwitch {
  state: "idle" | "switching" | "failed";
  from: string | null;
  to: string | null;
  reason: string | null;
  unloaded: string[];
}

export interface HostLocalModels {
  active: string | null;
  provider: "llama-server" | "ollama" | null;
  switch: HostLocalSwitch | null;
  models: HostLocalModel[];
  /** El que programa en las corridas de código locales, si no es el que charla. */
  code_model?: string | null;
  /** Quién hace qué en el modelo local, con el nombre real de cada modelo (host: `local_parts`). */
  parts?: LocalModelPart[];
}

export interface HostRecommendation {
  model_id: string;
  quant: string;
  runtime: string;
  context_tokens: number;
  spore_model: string;
  spore_tier: SporeTier;
  can_run_locally: boolean;
  rationale: string;
}

export interface HostPolicy {
  mode: EscalationMode;
  error_threshold: number;
  confidence_threshold: number;
  escalate_on_low_confidence: boolean;
  entropy_threshold?: number;
}

export interface HostCloudStatus {
  configured: boolean;
  backend: string | null;
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  keyConfigured: boolean;
  maxTokensParam: string | null;
}

export interface HostCloudStatusWire {
  configured: boolean;
  backend: string | null;
  provider: string | null;
  base_url: string | null;
  model: string | null;
  key_configured: boolean;
  max_tokens_param: string | null;
}

export interface HostState {
  online: boolean;
  health: HostHealth | null;
  recommendation: HostRecommendation | null;
  policy: HostPolicy | null;
  cloud: HostCloudStatus | null;
  /** El catálogo Local del host; null con un host que no lo expone. */
  localModels: HostLocalModels | null;
  setMode: (mode: EscalationMode) => Promise<void>;
  /** Pide al host que cambie el modelo local activo (dice el motivo si no puede). */
  selectLocalModel: (id: string) => Promise<string | null>;
  refresh: () => void;
}

const BASE = LOCAL_HOST_BASE_URL;
const POLL_MS = 10000;
// Mientras cambia de modelo local se mira más seguido: el selector muestra el progreso.
const SWITCH_POLL_MS = 1500;

export function normalizeCloudStatus(status: HostCloudStatusWire): HostCloudStatus {
  return {
    configured: status.configured,
    backend: status.backend,
    provider: status.provider,
    baseUrl: status.base_url,
    model: status.model,
    keyConfigured: status.key_configured,
    maxTokensParam: status.max_tokens_param,
  };
}

export function useHost(): HostState {
  const [online, setOnline] = useState(false);
  const [health, setHealth] = useState<HostHealth | null>(null);
  const [recommendation, setRecommendation] = useState<HostRecommendation | null>(null);
  // Las dos deciden a qué modelo va un mensaje, también el que se manda antes de que el motor atienda.
  const [policy, setPolicy] = useLastSeen<HostPolicy | null>("policy", null);
  const [cloudWire, setCloud] = useLastSeen<HostCloudStatusWire | null>("cloud", null);
  const cloud = useMemo(() => cloudWire && normalizeCloudStatus(cloudWire), [cloudWire]);
  const [localModels, setLocalModels] = useState<HostLocalModels | null>(null);

  const loadLocalModels = useCallback(async (signal?: AbortSignal) => {
    try {
      const listing = await fetchJson<HostLocalModels>(`${BASE}/v1/local-models`, { signal });
      setLocalModels(listing);
      return listing;
    } catch {
      // Un host anterior al selector Local no tiene la ruta: queda el catálogo fijo.
      setLocalModels(null);
      return null;
    }
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [h, r, p, c] = await Promise.all([
        fetchJson<HostHealth>(`${BASE}/health`, { signal }),
        fetchJson<HostRecommendation>(`${BASE}/v1/recommend`, { signal }),
        fetchJson<HostPolicy>(`${BASE}/v1/policy`, { signal }),
        fetchJson<HostCloudStatusWire>(`${BASE}/v1/cloud`, { signal }),
      ]);
      setHealth(h);
      setRecommendation(r);
      setPolicy(p);
      setCloud(c);
      setOnline(true);
      await loadLocalModels(signal);
    } catch {
      setOnline(false);
    }
  }, [loadLocalModels, setCloud, setPolicy]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const id = window.setInterval(() => void load(controller.signal), POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [load]);

  const setMode = useCallback(async (mode: EscalationMode) => {
    try {
      const updated = await fetchJson<HostPolicy>(`${BASE}/v1/policy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      setPolicy(updated);
    } catch {
      // Host offline — leave current state untouched.
    }
  }, [setPolicy]);

  const switching = localModels?.switch?.state === "switching";
  useEffect(() => {
    if (!switching) return;
    const id = window.setInterval(() => void loadLocalModels(), SWITCH_POLL_MS);
    return () => window.clearInterval(id);
  }, [switching, loadLocalModels]);

  const selectLocalModel = useCallback(async (id: string) => {
    try {
      await fetchJson<HostLocalSwitch>(`${BASE}/v1/local-models/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      await loadLocalModels();
      return null;
    } catch (error) {
      return messageOf(error);
    }
  }, [loadLocalModels]);

  const refresh = useCallback(() => void load(), [load]);

  return { online, health, recommendation, policy, cloud, localModels, setMode, selectLocalModel, refresh };
}
