/**
 * Los modelos locales del catálogo (Cerebro → Modelos): si entran en la máquina, su descarga y cómo
 * se dicen, los mismos en el escritorio (`LocalModelTiles`) y en el teléfono (spec
 * 2026-11-24-movil-daimon §7 quater). El teléfono baja, pausa y reanuda; cancelar (borra lo bajado
 * a medias) queda en la PC.
 */

import { failure, type BotsClientOptions } from "./bots";

export type ModelFit = "entra" | "entra justo" | "no entra";

/** Las capacidades de un modelo local: conversa, ve imágenes, lee el texto de una captura, programa. */
export type ModelCapability = "chat" | "images" | "captures" | "code";

/** Un modelo local del catálogo, ya evaluado contra esta máquina por el host. */
export interface CatalogModel {
  id: string;
  name: string;
  does: string;
  disk_gb: number;
  vram_gb: number;
  ram_gb: number;
  license: string;
  basis: "medido" | "estimado";
  note: string;
  /** Los modelos que trae adentro cuando es un conjunto (Daimon-O); vacío si es uno solo. */
  parts: string[];
  /** Lo que sabe hacer, para dibujarlo con íconos. Un host anterior no lo trae. */
  capabilities?: ModelCapability[];
  /** Es el modelo local que Daimon está usando. */
  active: boolean;
  /** Se puede poner en uso ahora: está instalado y la app sabe configurarlo. */
  usable: boolean;
  installed: boolean;
  /** Tiene origen y huella verificados: se puede bajar con un clic. */
  downloadable: boolean;
  /** La descarga en curso o la última, si hubo. */
  download: ModelDownload | null;
  fit: ModelFit;
  runs_on: "placa" | "procesador" | null;
  reason: string;
}

/** Cómo va la descarga de un modelo. */
export interface ModelDownload {
  status: "running" | "paused" | "complete" | "error";
  total_bytes: number;
  done_bytes: number;
  /** De 0 a 1. */
  progress: number;
  current_file: string;
  error: string | null;
}

export interface ModelCatalog {
  hardware: { gpu: string | null; vram_gb: number; ram_gb: number; free_disk_gb: number };
  /** El más completo que corre en esta máquina; `null` si no corre ninguno. */
  recommended: string | null;
  /** El último cambio de modelo; `null` si nunca hubo. */
  switch: ModelSwitch | null;
  models: CatalogModel[];
}

/** Cómo va (o cómo terminó) el cambio al modelo `to`. */
export interface ModelSwitch {
  state: "cambiando" | "listo" | "error";
  to: string;
  from: string | null;
  error?: string;
}

/**
 * El ícono de cada modelo: Daimon-O lleva su monitor; los demás, el logo de su autor (las marcas de
 * `ModelBrandIcon` del escritorio).
 */
export const MODEL_BRAND: Record<string, "daimon" | "google" | "qwen"> = {
  "daimon-o": "daimon",
  "daimon-o-nucleo": "daimon",
  "gemma-4-e4b": "google",
  "qwen3-1.7b": "qwen",
};

/** Cada cuánto se relee el catálogo mientras algo se está bajando. */
export const MODEL_CATALOG_POLL_MS = 1500;
/** Lecturas seguidas sin respuesta tras las que se deja de preguntar por el avance. */
export const MODEL_CATALOG_MAX_MISSES = 3;

export function gb(value: number): string {
  return `${Number(value.toFixed(1)).toLocaleString("es")} GB`;
}

/** Lo que mide el evaluador, en una frase: va en la ayuda del título. */
export function hardwareLine(hardware: ModelCatalog["hardware"]): string {
  const gpu = hardware.gpu ? `${hardware.gpu} con ${gb(hardware.vram_gb)}` : "sin placa detectada";
  return `Tu equipo: ${gpu}, ${gb(hardware.ram_gb)} de RAM y ${gb(hardware.free_disk_gb)} libres en el disco. Con eso se calcula qué modelo entra.`;
}

export function modelHelp(model: CatalogModel): string {
  const asks = `Pide ${gb(model.disk_gb)} de disco, ${gb(model.vram_gb)} de placa (o ${gb(model.ram_gb)} de RAM sin placa); ${model.basis} en una GTX 1650.`;
  // En la cajita van los íconos de lo que sabe hacer: acá, dicho en palabras, lo que trae adentro,
  // el porqué del veredicto y lo que pide.
  const trae = (model.parts?.length ?? 0) > 0 ? `Trae ${model.parts.join(", ")}.` : "";
  return [model.does, trae, model.reason, asks, model.note, `Licencia: ${model.license}.`].filter(Boolean).join(" ");
}

/** Qué ofrece el botón de descarga según cómo quedó la última. */
export function downloadVerb(model: CatalogModel): string {
  if (model.download?.status === "paused") return "Reanudar";
  if (model.download?.status === "error") return "Reintentar";
  return "Descargar";
}

/** El renglón de estado: la descarga manda sobre el veredicto mientras dura. */
export function modelStatusLine(model: CatalogModel, recommended: boolean, switching = false): string {
  const download = model.download;
  if (switching) return "cambiando a este modelo…";
  if (model.active) return "en uso";
  if (download?.status === "running") return `bajando · ${Math.floor(download.progress * 100)} %`;
  if (download?.status === "paused") return `en pausa · ${Math.floor(download.progress * 100)} %`;
  if (model.installed) return `${model.fit} · instalado`;
  if (!model.downloadable) return `${model.fit} · sin descarga todavía`;
  return recommended ? `${model.fit} · recomendado` : model.fit;
}

/** Si se puede bajar desde acá: tiene origen, no está instalado y entra. */
export function canDownloadModel(model: CatalogModel): boolean {
  return model.downloadable && !model.installed && model.fit !== "no entra";
}

/** El catálogo por el host, para el teléfono: leerlo, bajar o reanudar, y pausar. */
export function createModelCatalogClient(options: BotsClientOptions) {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const headers = () => ({ ...(options.headers?.() ?? {}) });
  const download = (id: string) => `${base()}/v1/models/${encodeURIComponent(id)}/download`;
  return {
    async catalog(): Promise<ModelCatalog> {
      const res = await options.fetch(`${base()}/v1/models/catalog`, { headers: headers() });
      if (!res.ok) throw await failure(res, "No se pudo leer el catálogo de modelos");
      return (await res.json()) as ModelCatalog;
    },
    async start(id: string): Promise<ModelDownload> {
      const res = await options.fetch(download(id), { method: "POST", headers: headers() });
      if (!res.ok) throw await failure(res, "No se pudo empezar la descarga");
      return (await res.json()) as ModelDownload;
    },
    async pause(id: string): Promise<ModelDownload | null> {
      const res = await options.fetch(`${download(id)}/pause`, { method: "POST", headers: headers() });
      if (!res.ok) throw await failure(res, "No se pudo pausar la descarga");
      return (await res.json()) as ModelDownload | null;
    },
  };
}
