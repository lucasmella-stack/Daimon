export const BubbleState = {
  Idle: "idle",
  Listening: "listening",
  Thinking: "thinking",
  Speaking: "speaking",
} as const;
export type BubbleState = (typeof BubbleState)[keyof typeof BubbleState];

// ── DAIMON-PORTABLE ────────────────────────────────────────────────────────

/** Hardware tier of the portable device */
export const PortableModel = {
  Lite: "lite",
  Standard: "standard",
  Pro: "pro",
} as const;
export type PortableModel = (typeof PortableModel)[keyof typeof PortableModel];

/** Active AI model stack on the portable device */
export const PortableLLM = {
  Qwen05b: "qwen-0.5b",
  Qwen15b: "qwen-1.5b",
  Qwen7b: "qwen-7b",
} as const;
export type PortableLLM = (typeof PortableLLM)[keyof typeof PortableLLM];

/** USB connection state of the portable device */
export const PortableUsbState = {
  Disconnected: "disconnected",
  Connected: "connected",
  Serving: "serving",
} as const;
export type PortableUsbState =
  (typeof PortableUsbState)[keyof typeof PortableUsbState];

/** Runtime status reported by the device over USB/WiFi */
export interface PortableStatus {
  model: PortableModel;
  llm: PortableLLM;
  /** Current inference speed in tokens/second */
  tokensPerSec: number;
  /** RAM used in MB */
  ramUsedMb: number;
  /** RAM total in MB */
  ramTotalMb: number;
  /** NVMe storage used in GB */
  storageUsedGb: number;
  /** NVMe storage total in GB */
  storageTotalGb: number;
  /** SoC temperature in Celsius */
  tempC: number;
  usbState: PortableUsbState;
  bubbleState: BubbleState;
}

/** Message in a portable chat session */
export interface PortableChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** Optional: audio transcription source */
  fromVoice?: boolean;
  /** Optional: image attached to this message */
  imageUrl?: string;
}

// ── CHAT CONVERSATIONS ──────────────────────────────────────────────────────

/** A saved chat conversation with its full message history. */
export interface Conversation {
  /** Unique identifier (uuid). */
  id: string;
  /** Human-readable title (auto-generated from first user message). */
  title: string;
  /** Creation timestamp (ms since epoch). */
  createdAt: number;
  /** Last activity timestamp (ms since epoch). */
  updatedAt: number;
  /** Whether the user pinned this conversation to the top. */
  pinned: boolean;
  /** Tabler icon id used by the shell history list. */
  icon?: ConversationIconId;
  /** Accent color id used by the shell history list. */
  color?: ConversationColorId;
  /** Document project this conversation asks its questions to, if any. */
  projectId?: string | null;
  /** Full message history for this conversation. */
  messages: ConversationMessage[];
}

export type ConversationIconId =
  | "message"
  | "code"
  | "sparkles"
  | "brain"
  | "terminal"
  | "bug"
  | "rocket"
  | "book";

export type ConversationColorId =
  | "slate"
  | "indigo"
  | "cyan"
  | "emerald"
  | "amber"
  | "rose"
  | "fuchsia";

export interface ConversationContentPart {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string };
}

export interface ConversationSporeRouting {
  domain: string;
  spore: string;
}

/** One cited document of a RAG answer: pages are 1-based, as the reader sees them. */
export interface ConversationRagSource {
  sourceId: string | null;
  document: string;
  pages: number[];
  bestPage: number;
}

export interface ConversationDaimonRouting {
  source: "local" | "cloud" | string;
  phase?: string | null;
  resolvedModel?: string | null;
  requestedLocalModel?: string | null;
  requestedCloudModel?: string | null;
  localModel?: string | null;
  cloudModel?: string | null;
  cloudAvailable?: boolean | null;
  policyMode?: string | null;
  /** How the turn actually finished (e.g. "cloud_unavailable" when escalation failed). */
  finishReason?: string | null;
  /** Why a cloud escalation failed and the turn degraded to local. */
  cloudError?: string | null;
  /** Lo que midió el motor local en el turno (tok/s y conteos). Null si contestó la nube. */
  timings?: ConversationTimings | null;
  /** Set when the turn was answered by a document project's RAG (`source: "rag"`). */
  projectId?: string | null;
  projectName?: string | null;
  sources?: ConversationRagSource[] | null;
  ragAnswerId?: string | null;
  ragError?: string | null;
  /** El turno llevó datos privados (la ficha con candado o un recuerdo personal). */
  usedPrivate?: boolean | null;
}

/** Medidas del motor local para un turno, tal como las reporta llama-server. */
export interface ConversationTimings {
  promptTokens: number;
  completionTokens: number;
  /** tok/s del prefill (leer el prompt). */
  promptTokensPerSecond: number | null;
  /** tok/s de generación: lo que se siente al leer la respuesta. */
  decodeTokensPerSecond: number | null;
  promptMs: number | null;
  decodeMs: number | null;
  cachedTokens: number;
}

/** A single message in a saved conversation. */
export interface ConversationMessage {
  role: "user" | "assistant" | "system";
  content: string | ConversationContentPart[];
  timestamp?: number;
  spore?: ConversationSporeRouting | null;
  daimon?: ConversationDaimonRouting | null;
  /** Respuesta armada con datos privados: no se manda a un turno de nube ni a la memoria. */
  private?: boolean;
}

// ── AGENT KERNEL ───────────────────────────────────────────────────────────

export type AgentRunStatus =
  | "queued"
  | "running"
  | "paused"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

/** Durable collaboration session. It is intentionally not a chat Conversation. */
export interface AgentSessionSummary {
  id: string;
  title: string;
  workspace: string;
  surface: string;
  createdAt: number;
  updatedAt: number;
  /** Rail flags, kept by the host inside the session metadata. */
  pinned?: boolean;
  archived?: boolean;
  /** Marcada como no leída desde el menú; se limpia al abrirla. */
  unread?: boolean;
  /** Lugar que se le dio a mano dentro de su grupo de la lista. */
  order?: number;
  /** La PR de la rama de la sesión, si GitHub la conoce (el host la averigua con `gh`). */
  pr?: AgentSessionPr;
}

export interface AgentSessionPr {
  number: number;
  state: "open" | "draft" | "merged";
  url: string;
}

export interface AgentTaskSummary {
  id: string;
  runId: string;
  title: string;
  agentId: string;
  status: string;
  /** El modelo que respondió, cuando el host ya lo sabe. */
  model?: string;
  dependsOn: string[];
  writeScopes: string[];
  mandatory: boolean;
}

export interface AgentRunSummary {
  id: string;
  sessionId: string;
  objective: string;
  surface: string;
  workspace: string;
  mode: "copilot" | "team";
  status: AgentRunStatus;
  createdAt: number;
  updatedAt: number;
  tasks: AgentTaskSummary[];
}
