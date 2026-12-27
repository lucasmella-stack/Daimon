import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/** Los cuatro papeles del traje, en el orden de reparto (charla, código, capturas, imágenes). */
export type TrajePapelId = "charla" | "codigo" | "capturas" | "imagenes";

export interface TrajeMedicion {
  escribe_tps: number;
  lee_tps: number;
  vram_mb: number;
  ram_mb: number;
  segundos_imagen: number | null;
}

export interface TrajePapel {
  model_id: string;
  rank: number;
  medicion: TrajeMedicion | null;
  /** Calibrado por debajo del piso del papel (charla 20 tok/s, código 10). */
  lento: boolean;
  apagado: boolean;
  fijo: boolean;
  fecha: string;
}

export interface TrajePerfil {
  papeles: Partial<Record<TrajePapelId, TrajePapel>>;
}

/** Una línea de `traje.log` que es una acción del vigía. */
export interface TrajeAccion {
  t: number;
  papel: TrajePapelId | null;
  senal: string | null;
  accion: string;
  error: string | null;
  avisos?: string | null;
}

/** Un modelo que el vigía propone bajar (el traje no baja nada por su cuenta). */
export interface TrajePropuesta {
  t: number;
  papel: TrajePapelId;
  model_id: string;
  gb: number;
}

export interface TrajeEstado {
  calibrado: boolean;
  perfil: TrajePerfil | null;
  sin_marca: string[];
  acciones: TrajeAccion[];
  propuestas: TrajePropuesta[];
  aviso: string | null;
  /** Si en esta máquina lo local no alcanza (charla o código apagados o lentos) y por qué. */
  nube?: { recomienda: boolean; motivo: string | null } | null;
  /** La persona eligió usar sólo la nube: no se calibra al arrancar ni se proponen modelos locales. */
  solo_nube?: boolean;
}

/** `POST /v1/traje/solo-nube`: pone o saca la marca de «uso sólo la nube». */
export function soloNubeTraje(activo: boolean): Promise<TrajeEstado> {
  return fetchJson(`${BASE}/solo-nube`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ activo }),
  });
}

/** `POST /v1/traje/actuar`: reinicia o recalibra un papel por el mismo camino que el vigía. */
export function actuarTraje(accion: "reiniciar" | "recalibrar", papel: TrajePapelId): Promise<TrajeEstado> {
  return fetchJson(`${BASE}/actuar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accion, papel }),
  });
}

const BASE = `${LOCAL_HOST_BASE_URL}/v1/traje`;

/** `GET /v1/traje`: cómo está calibrado el equipo, lo último del vigía y lo que propone. */
export function getTraje(): Promise<TrajeEstado> {
  return fetchJson(BASE, { cache: "no-store" });
}

/** `POST /v1/traje/adoptar`: toma los archivos afinados a mano y devuelve el estado nuevo. */
export function adoptarTraje(): Promise<TrajeEstado> {
  return fetchJson(`${BASE}/adoptar`, { method: "POST" });
}

/** Quién redacta los avisos del traje: nadie (texto fijo), el motor local o la nube activa. */
export type TrajeCuidador = "ninguno" | "local" | "nube";

/** `GET /v1/traje/cuidador`. */
export function getCuidador(): Promise<{ modelo: TrajeCuidador }> {
  return fetchJson(`${BASE}/cuidador`, { cache: "no-store" });
}

/** `PUT /v1/traje/cuidador`. */
export function elegirCuidador(modelo: TrajeCuidador): Promise<{ modelo: TrajeCuidador }> {
  return fetchJson(`${BASE}/cuidador`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelo }),
  });
}

/** Una novedad del traje para el monitorcito: el texto y lo que ofrece hacer el traje. */
export interface TrajeAviso {
  id: string;
  texto: string;
  accion: { accion: "reiniciar" | "recalibrar"; papel: TrajePapelId } | null;
}

/** `GET /v1/traje/aviso?desde=<epoch>`: lo nuevo del traje, redactado por quien cuida la PC. */
export function getAvisoTraje(desde: number): Promise<{ aviso: TrajeAviso | null }> {
  return fetchJson(`${BASE}/aviso?desde=${desde}`, { cache: "no-store" });
}
