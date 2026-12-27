/**
 * El kernel y sus módulos: los tipos, las reglas del tablero y su cliente, compartidos por el
 * escritorio (`apps/shell/src/app/kernel/*` los reexporta) y el teléfono (
 * §7 quater). Tipos del modelo de carga de conocimiento de Daimon:
 * el kernel es el conocimiento siempre residente; los módulos (spores) entran y salen por el router.
 */

import { failure, type BotsClientOptions } from "./bots";
import { localModelName } from "./localModels";

export type KernelRole = "kernel" | "module";

/** Estado de un módulo visto desde el panel. */
export type KernelModuleStatus = "loaded" | "available" | "missing" | "disabled";

export interface KernelModule {
  /** Identificador estable para el toggle (path o nombre del artefacto). */
  id: string;
  name: string;
  domain: string;
  role: KernelRole;
  keywords: string[];
  status: KernelModuleStatus;
  /** Si el chat puede usarlo. Es el interruptor del panel; `status` dice en
   *  qué estado está el KV, que es otra cosa. Sin el campo (camino legacy),
   *  se toma como encendido: es lo que el chat hacía siempre. */
  enabled?: boolean;
  sizeBytes: number;
  corpusTokens: number | null;
  modelName: string | null;
  artifactName: string | null;
  /** Si se puede borrar: los indispensables (el de Daimon, los manuales de los agentes) no. */
  removable?: boolean;
  /** Escape hatch: cualquier campo extra que traiga el backend de más. */
  extra?: Record<string, unknown>;
}

/** Qué motor está sirviendo el kernel: sidecar HF, contenedor nativo llama.cpp,
 *  inyección por texto, o aún sin backend conectado. */
export type KernelEngineKind = "sidecar-hf" | "llama-native" | "text" | "unknown";

/**
 * En qué anda el kernel nativo. Era el espejo de `KernelResidency` del host
 * (`native_states.py`, que se sacó el 5/11 con los estados KV): hoy el host
 * manda siempre `kind: "text"` y el panel no muestra la residencia.
 *
 * - `working`: hubo un turno resuelto por el KV nativo en esta sesión. Es el
 *   único verde, y sale de una prueba positiva.
 * - `ready`: los estados coinciden con el motor vivo pero todavía no se usó
 *   ninguno. **No es una falla** — el restore es perezoso, así que recién
 *   arrancado esto es lo correcto y pintarlo de rojo asusta sin motivo.
 * - `stale`: hay estados pero no se pueden restaurar con este motor. Se
 *   arregla recompilando, no usando el chat.
 * - `unknown`: no se pudo leer la config viva del motor. Nunca se sube a
 *   `working` por duda: un "no sé" en verde es la mentira que este tipo
 *   existe para no repetir.
 * - `absent`: no hay estados nativos configurados.
 *
 * **Por qué ya no hay un estado atado al slot.** Hasta el 15/9 esto salía de
 * comparar los `n_prompt_tokens` de `GET /slots` contra el manifiesto. Medido
 * contra el motor vivo, ese campo es la cuenta de la última tarea del slot y
 * no un inventario del KV: el panel decía "no residente" con el kernel
 * andando.
 */
export type KernelResidencyState = "working" | "ready" | "stale" | "unknown" | "absent";

export interface KernelResidency {
  state: KernelResidencyState;
  /** Dominio del último turno servido por KV, o `null` si no hubo. */
  domain: string | null;
  /** Tokens que dice el manifiesto para ese combo, o `null`. */
  tokens: number | null;
  /** Hace cuántos segundos fue ese turno, o `null` si no hubo. */
  sinceSeconds: number | null;
  /** Frase legible, ya redactada en español por el host: se muestra tal cual. */
  detail: string;
}

export interface KernelEngineState {
  kind: KernelEngineKind;
  label: string;
  online: boolean;
  /** Tokens que el kernel ocupa en la ventana de contexto.
   *  `null` = el backend no lo reporta; `0` = un cero real (vive en el KV del
   *  slot y no ocupa prompt). No son lo mismo: no colapsarlos a "—". */
  occupiedTokens: number | null;
  /** Tamaño de la ventana de contexto del motor. */
  contextTokens: number | null;
  gpuName: string | null;
  /** La prueba de residencia contra el slot real. Ver `KernelResidency`. */
  residency: KernelResidency;
  /** Medidas de la etapa 3a cuando el motor las reporte (prefill, restore). */
  metrics?: {
    prefillSeconds?: number | null;
    restoreSeconds?: number | null;
    nativeBytes?: number | null;
  };
  extra?: Record<string, unknown>;
}

/** Un hecho del kernel tal como lo lee la persona: qué es y cuánto vale. */
export interface KernelFact {
  key: string;
  value: string;
  /** Qué es, en una frase. */
  is: string;
}

export interface KernelSection {
  title: string;
  facts: KernelFact[];
}

/** Un módulo que el kernel sabe que existe (no qué dice): nombre y para qué sirve. */
export interface KernelPointer {
  id: string;
  description: string;
}

/** Lo que Daimon sabe siempre, para la previsualización (`corpora/kernel.json`). */
export interface KernelContent {
  sections: KernelSection[];
  pointers: KernelPointer[];
}


export interface KernelState {
  engine: KernelEngineState;
  kernel: KernelModule | null;
  modules: KernelModule[];
  /** `null`/ausente si el host no lo manda (camino legacy o sin kernel.json). */
  content?: KernelContent | null;
  loadedAt: number | null;
  /** Cuántos módulos de fábrica están borrados y se pueden recuperar. */
  removedCount?: number;
  /** El modelo de nube que puede redactar un módulo, si hay uno configurado. */
  cloudWriter?: string | null;
  /** Qué tiene roto el archivo de módulos apagados, si no se puede leer: el chat los usa a todos. */
  prefsError?: string | null;
}

/**
 * Contrato del backend del kernel. La implementación por defecto lee los
 * endpoints actuales (roster de host-rs + artefactos del host Python). Cuando
 * el sidecar nativo (etapa 3b) esté cableado, se registra un provider nuevo con
 * `registerKernelApiProvider` y el panel no cambia una línea.
 */
export interface KernelApi {
  load(signal?: AbortSignal): Promise<KernelState>;
  /** Deja o no deja que el chat use un módulo (`PUT /v1/kernel/modules/{id}`). */
  setEnabled(id: string, enabled: boolean): Promise<void>;
  /** Crea un módulo de conocimiento (`POST /v1/kernel/modules`). */
  create(input: NewModuleInput): Promise<NewModuleResult>;
  /** Redacta un módulo a partir de lo que pide la persona y lo prueba; no guarda nada. */
  draft?(description: string, source: string, writer: ModuleWriter): Promise<TestedDraft>;
  /** Prueba un borrador (después de que la persona lo corrigió). */
  check?(draft: ModuleDraft): Promise<TestedDraft>;
  /** Borra un módulo: uno creado se va del disco; uno de fábrica deja de listarse. */
  remove?(id: string): Promise<void>;
  /** Devuelve a la lista los de fábrica borrados. */
  restore?(): Promise<void>;
}

/** El borrador de un módulo, con las preguntas con las que se lo prueba. */
export interface ModuleDraft {
  name: string;
  keywords: string[];
  content: string;
  questions: { question: string; expected: string }[];
}

/** Quién redacta un módulo pedido: el modelo de esta máquina o la nube. */
export type ModuleWriter = 'local' | 'cloud';

/** Un borrador ya puesto a prueba por el host. */
export interface TestedDraft {
  draft: ModuleDraft;
  /** Lo que le falta para ser un módulo (forma); vacío si está bien. */
  problems: string[];
  /** Cada pregunta de prueba hecha al modelo local con el manual adelante. */
  answers: { question: string; expected: string; answer: string; ok: boolean }[];
  /** Si se puede guardar. */
  passed: boolean;
  /** Quién lo redactó; sólo cuando lo redactó un modelo. */
  written_by?: string;
}

export interface NewModuleInput {
  name: string;
  /** Palabras que, en la pregunta, hacen que el chat lo use. */
  keywords: string[];
  /** El manual que recibe el modelo cuando lo usa. */
  content: string;
  /** El grupo de Módulos desde el que se creó (`ModuleThemeId`); queda en su dominio. */
  theme?: string;
}

export interface NewModuleResult {
  id: string;
  /** false si host-rs no lo recargó: queda guardado y entra al reiniciarse. */
  reloaded: boolean;
  detail: string | null;
}


/**
 * Qué pasa hoy con un módulo que el kernel sabe que existe:
 * - `precargado`: tiene su estado nativo compilado; el experto contesta en segundos.
 * - `texto`: está instalado pero sin estado; entra al turno como texto.
 * - `apagado`: la persona lo apagó en el panel; el chat no lo usa.
 * - `no instalado`: el kernel lo nombra pero no hay módulo (hoy, iDott).
 */
export type PointerAvailability = "precargado" | "texto" | "apagado" | "no instalado";

export function pointerAvailability(id: string, modules: KernelModule[]): PointerAvailability {
  const module = modules.find((m) => m.id === id);
  if (!module) return "no instalado";
  if (module.enabled === false) return "apagado";
  return module.status === "missing" ? "texto" : "precargado";
}

/** Un módulo en la lista del panel: cuál es, para qué sirve (si el kernel lo dice) y cómo está. */
export interface ModuleRow {
  id: string;
  /** La frase del kernel sobre el módulo, o vacío si el kernel no lo nombra. */
  description: string;
  availability: PointerAvailability;
}

/**
 * La lista que ve la persona: todos los módulos instalados, y al final lo que
 * el kernel nombra sin que esté instalado. Antes salía sólo de los punteros de
 * `kernel.json`, y el panel decía 21 con 39 instalados.
 */
export function moduleRows(content: KernelContent, modules: KernelModule[]): ModuleRow[] {
  const described = new Map(content.pointers.map((pointer) => [pointer.id, pointer.description]));
  const installed = modules
    .filter((module) => module.role === "module")
    .map((module) => ({
      id: module.id,
      description: described.get(module.id) ?? "",
      availability: pointerAvailability(module.id, modules),
    }));
  const ids = new Set(installed.map((row) => row.id));
  const missing = content.pointers
    .filter((pointer) => !ids.has(pointer.id))
    .map((pointer) => ({ id: pointer.id, description: pointer.description, availability: "no instalado" as const }));
  return [...installed, ...missing];
}

/**
 * Segundos medidos, legibles: dos decimales como mucho. El host manda el float
 * crudo del reloj ("0.05669398300051398") y así se veía en el panel.
 */
export function formatSeconds(seconds: number): string {
  return `${Number(seconds.toFixed(2))}s`;
}


/**
 * El manual más largo que acepta el host (`kernel_modules.MAX_CONTENT_CHARS`):
 * entra entero en cada turno que lo nombra y el contexto local es de 16k
 * tokens. `modules.mirror.test.ts` lo ata al número del host.
 */
export const MAX_MANUAL_CHARS = 24_000;

/** El interruptor del panel. Sin el campo (camino legacy) cuenta como encendido. */
export function isModuleEnabled(module: KernelModule): boolean {
  return module.enabled !== false;
}

/** El manual de herramientas de un agente: va en su prompt y no se apaga. */
export function isPromptModule(module: KernelModule): boolean {
  return module.extra?.engine === "prompt";
}

/** El nombre que se lee: sin los prefijos internos de los corpus. */
export function moduleLabel(module: KernelModule): string {
  if (module.id.startsWith("skill_")) return module.name.replace(/^skill_/, "");
  if (module.id.startsWith("toolcalling_")) return `agente ${module.name.replace(/^toolcalling_/, "")}`;
  return module.name;
}

/** Miles con un decimal: 2.633 tokens se lee "2.6k" sin ruido. */
export function tokenLabel(tokens: number | null | undefined): string {
  if (!tokens) return "—";
  return `${Math.round(tokens / 100) / 10}k`;
}

/** "uv, uv venv,  uvx" → ["uv", "uv venv", "uvx"]. */
export function parseKeywords(raw: string): string[] {
  return raw
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// El tablero del Kernel en palabras: lo mismo en el escritorio (`KernelPreview`, `EngineCard`) y en
// el teléfono.

/** Los tres módulos de herramientas, con el nombre que entiende cualquiera. */
export const MODULE_FRIENDLY_NAMES: Record<string, string> = {
  toolcalling_browser: "navegador",
  toolcalling_code: "código",
  toolcalling_computer: "computadora",
};

/** La ayuda de cada panel del tablero. */
export const KERNEL_HELP = {
  always: "Lo que Daimon sabe en cada pregunta, sin que se lo pidas: quién sos, sus reglas, cómo trabajás y su carácter. Los módulos en verde también van siempre.",
  onDemand: "Conocimiento por tema. Cada módulo le llega al modelo sólo cuando tu pregunta lo toca; el resto del tiempo no ocupa lugar.",
  engine: "El motor que sirve el kernel: si está en línea, con qué modelos y cuánto contexto ocupa.",
} as const;

/** Lo primero del panel «Estado»: si el kernel está andando. */
export function kernelStatusLabel(online: boolean, loaded: boolean): { ok: boolean; label: string } {
  const ok = online && loaded;
  return { ok, label: ok ? "Funcionando" : online ? "Sin kernel cargado" : "Motor sin conexión" };
}

/**
 * Cada etiqueta de la residencia dice lo que el host probó, ni más ni menos (ver
 * `KernelResidencyState`): `working` nombra el mecanismo («por KV») en vez de decir «residente», y
 * `stale` dice lo accionable («requiere recompilar»).
 */
export const RESIDENCY_LABEL: Record<KernelResidencyState, string> = {
  working: "kernel funcionando por KV",
  ready: "listo, sin usar todavía",
  stale: "requiere recompilar",
  absent: "sin estados nativos",
  unknown: "no se puede verificar",
};

/** Un tamaño de artefacto: «0 B», «512 B», «1.25 MB» (dos decimales, como el banco de módulos). */
export function formatSporeSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

/**
 * Cuánto contexto ocupa el kernel ahora, distinguiendo `null` (el backend no reporta el dato) de
 * `0` (un cero real: con estados nativos el kernel vive en el KV del slot y no gasta prompt).
 */
export function formatOccupancy(engine: KernelEngineState): string {
  const { occupiedTokens, contextTokens, online } = engine;
  if (occupiedTokens === null) return online ? "no reportado por el backend" : "sin host";
  if (occupiedTokens === 0) {
    return contextTokens ? `no ocupa (0 / ${contextTokens.toLocaleString()})` : "no ocupa contexto";
  }
  return contextTokens
    ? `${occupiedTokens.toLocaleString()} / ${contextTokens.toLocaleString()}`
    : `${occupiedTokens.toLocaleString()} tokens`;
}

/** La hora de la última carga, o un guion si el host no la reportó. */
export function formatLastLoad(loadedAt: number | null): string {
  return loadedAt ? new Date(loadedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—";
}

/** El equipo local de `/health` (`local_team`): el modelo primario, el auxiliar y si está listo. */
export interface LocalTeam {
  ready: boolean;
  primary: string;
  helper: string;
}

/**
 * Los datos del motor en renglones (título a la izquierda, valor a la derecha) para el panel
 * «Estado». `team`: `undefined` si no se sabe nada del host (no se dice nada del modelo), `null`
 * si el host contestó sin equipo local. El GPU no va: está en la barra. «Listo» no se dice; que el
 * equipo no esté listo, sí.
 */
export function engineFacts(state: KernelState, team: LocalTeam | null | undefined): { title: string; value: string }[] {
  const { engine } = state;
  const metrics = engine.metrics;
  const facts: { title: string; value: string }[] = [
    { title: "Backend", value: engine.label },
    ...(team
      ? [
          // El modelo local de Daimon se llama igual en toda la app: «Daimon-O», no su alias.
          { title: "Modelo primario", value: localModelName(team.primary) },
          { title: "Modelo auxiliar", value: team.helper },
        ]
      : team === null
        ? [{ title: "Modelo local", value: "sin equipo local" }]
        : []),
    { title: "Contexto ocupado", value: formatOccupancy(engine) },
    { title: "Última carga", value: formatLastLoad(state.loadedAt) },
  ];
  if (team && !team.ready) facts.push({ title: "Equipo local", value: "no listo" });
  // Por texto no hay estados KV: restore y tamaño del estado no aplican (5/11).
  if (metrics && engine.kind === "llama-native") {
    facts.push(
      { title: "Prefill", value: typeof metrics.prefillSeconds === "number" ? formatSeconds(metrics.prefillSeconds) : "—" },
      { title: "Restore", value: typeof metrics.restoreSeconds === "number" ? formatSeconds(metrics.restoreSeconds) : "—" },
      { title: "Estado nativo", value: typeof metrics.nativeBytes === "number" ? formatSporeSize(metrics.nativeBytes) : "—" },
    );
  }
  return facts;
}

/**
 * El ícono de cada módulo, por el nombre del ícono de Tabler: cada app lo resuelve con su paquete
 * (`@tabler/icons-react` en el escritorio, `@tabler/icons-react-native` en el teléfono). Un ícono
 * por herramienta, siempre en el color del texto.
 */
const MODULE_ICON_BY_ID: Record<string, string> = {
  bun: "IconPackage",
  cloudflare_pages: "IconCloud",
  daimon: "IconCpu",
  drizzle: "IconDatabase",
  expo: "IconDeviceMobile",
  docker: "IconBrandDocker",
  fastapi: "IconApi",
  git: "IconBrandGit",
  git_manual: "IconBrandGit",
  github: "IconBrandGithub",
  huggingface: "IconMoodHappy",
  idott: "IconBluetooth",
  llamacpp: "IconCpu",
  nextjs: "IconBrandNextjs",
  playwright: "IconMasksTheater",
  pnpm: "IconBrandPnpm",
  polars: "IconTable",
  postgres: "IconDatabase",
  pydantic: "IconShieldCheck",
  pytest: "IconTestPipe",
  react: "IconBrandReact",
  "react-component": "IconComponents",
  "rust-tooling": "IconBrandRust",
  ruff: "IconWand",
  runpod: "IconServer",
  ssh: "IconTerminal2",
  systemd: "IconServer",
  tauri: "IconDeviceDesktop",
  toolcalling_browser: "IconWorldWww",
  toolcalling_code: "IconCode",
  toolcalling_computer: "IconDeviceDesktop",
  tailwind: "IconBrandTailwind",
  typescript: "IconBrandTypescript",
  uv: "IconBolt",
  vitest: "IconBrandVite",
  webgen: "IconWorldWww",
  woodpecker: "IconTestPipe",
  zod: "IconShieldCheck",
};

/** Todos los nombres de ícono que puede devolver `moduleIconName`: cada app los importa todos. */
export const MODULE_ICON_NAMES = [...new Set([...Object.values(MODULE_ICON_BY_ID), "IconTool", "IconBulb", "IconPuzzle"])];

/** El ícono de un módulo; los que no tienen uno propio usan el genérico. */
export function moduleIconName(module: KernelModule): string {
  if (MODULE_ICON_BY_ID[module.id] && module.id.startsWith("toolcalling_")) return MODULE_ICON_BY_ID[module.id]!;
  if (isPromptModule(module)) return "IconTool";
  if (module.id.startsWith("skill_")) return "IconBulb";
  return MODULE_ICON_BY_ID[module.id] ?? "IconPuzzle";
}

/** El ícono por el nombre solo, para un módulo que el kernel nombra y falta instalar. */
export function moduleIconNameById(id: string): string {
  if (MODULE_ICON_BY_ID[id]) return MODULE_ICON_BY_ID[id]!;
  if (id.startsWith("toolcalling_")) return "IconTool";
  if (id.startsWith("skill_")) return "IconBulb";
  return "IconPuzzle";
}

/**
 * El kernel por el host, para el teléfono: el estado armado (`GET /v1/kernel/state`), prender o
 * apagar un módulo y crear uno. El escritorio usa además un camino viejo de respaldo (`provider.ts`).
 */
export function createKernelClient(options: BotsClientOptions): KernelApi {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  return {
    async load(signal) {
      const res = await options.fetch(`${base()}/v1/kernel/state`, { headers: headers(false), signal });
      if (!res.ok) throw await failure(res, "No se pudo leer el kernel");
      const state = (await res.json()) as KernelState;
      return { ...state, loadedAt: state.loadedAt ?? Date.now() };
    },
    async setEnabled(id, enabled) {
      const res = await options.fetch(`${base()}/v1/kernel/modules/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: headers(true),
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw await failure(res, "No se pudo cambiar el módulo");
    },
    async create(input) {
      const res = await options.fetch(`${base()}/v1/kernel/modules`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify(input),
      });
      if (!res.ok) throw await failure(res, "No se pudo crear el módulo");
      return (await res.json()) as NewModuleResult;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Módulos: los módulos en palabras, para la cuadrícula y el detalle del escritorio
// (`ModulesSection`, `ModuleDetail`) y del teléfono.

/** Cómo entra al turno: por estado nativo (KV), por texto, o en el prompt de un agente. */
export function moduleEngineLabel(module: KernelModule): string {
  if (isPromptModule(module)) return "agente";
  return module.status === "missing" ? "texto" : "nativo";
}

/** Qué hace el interruptor de un módulo, o por qué no se apaga. */
export function modulePowerTitle(module: KernelModule): string {
  if (isPromptModule(module)) return `${module.name} es el manual de herramientas de un agente: no se apaga`;
  return isModuleEnabled(module)
    ? `Apagar ${module.name}: el chat deja de usarlo`
    : `Encender ${module.name}: el chat lo usa cuando la pregunta lo nombra`;
}

/** Cómo entra el módulo al turno, no si está encendido: eso es el interruptor. */
export const MODULE_STATUS_LABEL: Record<KernelModuleStatus, string> = {
  loaded: "en el slot",
  available: "estado nativo",
  missing: "por texto",
  disabled: "desactivado",
};

/** La línea de abajo de cada módulo en la cuadrícula: sus tokens y cómo entra. */
export const MODULES_FOOTNOTE = "Encendido, el chat lo usa cuando la pregunta lo nombra, en local y en la nube. Apagado, nunca.";

/** Lo que paga un turno que usa el módulo. */
export function moduleCostPerUse(module: KernelModule): string {
  if (isPromptModule(module)) return "Va en cada turno del agente, con su prefijo cacheado.";
  if (module.status === "missing") {
    const tokens = module.corpusTokens ? `≈ ${module.corpusTokens.toLocaleString()} tokens` : "El manual entero";
    return `${tokens} más en cada mensaje que lo usa, en local o en la nube.`;
  }
  return "Un experto local responde desde el estado nativo (GPU, unos segundos); el chat recibe sólo esa respuesta, no el manual.";
}

/** Para qué está el módulo, en una frase. */
export function moduleDescription(module: KernelModule): string {
  if (isPromptModule(module)) {
    return `Manual que ${String(module.extra?.agent ?? "el agente")} recibe en su system prompt en cada turno. Sin él no sabe usar sus herramientas.`;
  }
  return module.keywords.length
    ? "Entra como texto cuando la pregunta lo pide: el chat lo elige solo por sus palabras clave."
    : "Sin palabras clave todavía: el chat no lo elige solo hasta que tenga un spore.toml.";
}

function fmtTokens(value: unknown): string {
  return typeof value === "number" ? value.toLocaleString() : "—";
}

/** Los datos del detalle de un módulo, en renglones (título y valor), en el orden del escritorio. */
export function moduleDetailRows(module: KernelModule): { title: string; value: string; mono?: boolean }[] {
  const prompt = isPromptModule(module);
  const build = module.extra?.buildSeconds;
  return [
    { title: "Artefacto", value: module.artifactName ?? (prompt ? "system prompt" : "—"), mono: true },
    { title: "Modelo", value: module.modelName ?? (prompt ? "cualquiera" : "—"), mono: true },
    { title: "Costo por uso", value: moduleCostPerUse(module) },
    { title: "Tokens del manual ≈", value: fmtTokens(module.corpusTokens), mono: true },
    { title: "Tokens (estado)", value: fmtTokens(module.extra?.stateTokens), mono: true },
    { title: "Tamaño en disco", value: module.sizeBytes ? formatSporeSize(module.sizeBytes) : "—", mono: true },
    { title: "Compilación", value: typeof build === "number" ? `${Math.round(build)}s` : "—", mono: true },
    {
      title: "Palabras clave del router",
      value: module.keywords.length ? module.keywords.join(", ") : prompt ? "no rutea: va por el agente" : "—",
      mono: true,
    },
  ];
}

/** Si el formulario de un módulo nuevo se puede mandar: nombre, al menos una palabra y manual. */
export function newModuleReady(name: string, keywords: string, content: string): boolean {
  return name.trim().length >= 2 && parseKeywords(keywords).length > 0 && content.trim().length > 0;
}

// ---------------------------------------------------------------------------------------------
// Los temas de Cerebro → Módulos: los mismos grupos en el escritorio y en el teléfono.

export type ModuleThemeId = "process" | "web" | "python" | "ops" | "models" | "agents" | "other";

export interface ModuleTheme {
  id: ModuleThemeId;
  label: string;
  /** Qué hay en el grupo: va en el «?» de su título. */
  what: string;
  /** Si desde el panel se puede crear un módulo acá. Los manuales de los agentes no se crean a mano. */
  creatable: boolean;
}

/** Los temas de Cerebro → Módulos, en el orden en que se ven. */
export const MODULE_THEMES: readonly ModuleTheme[] = [
  {
    id: "process",
    label: "Formas de trabajar",
    what: "Procesos que Daimon sigue paso a paso: probar primero, depurar, verificar, idear.",
    creatable: true,
  },
  {
    id: "web",
    label: "Web y apps",
    what: "Lo que se usa para hacer sitios y aplicaciones: React, TypeScript, Tailwind y sus herramientas.",
    creatable: true,
  },
  { id: "python", label: "Python", what: "El lenguaje y sus herramientas: FastAPI, pytest, ruff, uv.", creatable: true },
  {
    id: "ops",
    label: "Servidores y código",
    what: "Git, Docker, bases de datos, despliegues y servidores.",
    creatable: true,
  },
  { id: "models", label: "Modelos y Daimon", what: "Los modelos de lenguaje y el propio Daimon.", creatable: true },
  {
    id: "agents",
    label: "Agentes",
    what: "El manual de herramientas de cada agente. Va en todos sus turnos: no se apaga.",
    creatable: false,
  },
  { id: "other", label: "Otros", what: "Los que no entran en ningún tema.", creatable: true },
];

const CREATABLE = new Set<string>(MODULE_THEMES.filter((theme) => theme.creatable).map((theme) => theme.id));
/** Partes del dominio que delatan web o apps aunque el módulo cuelgue de `tooling/`, `test/` o `lang/`. */
const WEB_PARTS = new Set(["node", "ts", "typescript", "js", "e2e", "mobile", "desktop"]);
/** Los que no tienen manifiesto (sólo corpus) y por eso no declaran dominio. */
const WITHOUT_DOMAIN: Record<string, ModuleThemeId> = { git: "ops" };

/**
 * El tema de un módulo. Sale del dominio que declara su manifiesto («web/frontend/react»,
 * `extra.path`), no de una lista de nombres: un módulo nuevo cae solo en su grupo. Los creados
 * desde el panel llevan el tema elegido adentro («custom/web/mi-lib»).
 */
export function moduleTheme(module: KernelModule): ModuleThemeId {
  if (isPromptModule(module)) return "agents";
  const path = typeof module.extra?.path === "string" ? module.extra.path : "";
  if (!path) return WITHOUT_DOMAIN[module.id] ?? "other";
  const parts = path.split("/");
  const [root, second] = parts;
  if (root === "custom") return parts.length > 2 && second && CREATABLE.has(second) ? (second as ModuleThemeId) : "other";
  if (root === "process") return "process";
  if (parts.includes("python")) return "python";
  if (root === "web" || parts.some((part) => WEB_PARTS.has(part))) return "web";
  if (root === "ml" || root === "apps" || parts.includes("llm")) return "models";
  if (root === "tooling" || root === "code" || root === "data" || root === "test" || root === "lang") return "ops";
  return "other";
}
