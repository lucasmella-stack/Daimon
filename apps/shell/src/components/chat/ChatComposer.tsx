import type { Dispatch, ReactNode, SetStateAction } from "react";
import {
  IconFolder,
  IconLayoutDashboard,
} from "@tabler/icons-react";
import { folderName, type BubbleState } from "@daimon/core";

import { EnterIcon } from "../icons/EnterIcon.js";
import { ComposerShell } from "../composer/ComposerShell";
import { StopButton } from "../composer/StopButton";
import { PhotoThumb } from "../composer/PhotoThumb";
import { photoSrc, type PhotoAttachment } from "../../app/photoAttachment";
import { ComposerTray } from "../composer/ComposerTray";
import { DictateButton } from "../composer/DictateButton";
import { VoiceEyesButton } from "../composer/VoiceEyesButton";
import { VoiceSmoke } from "../composer/VoiceSmoke";
import { CrtMonitor } from "../bubble/CrtMonitor";
import { Segmented } from "../ui/Segmented";
import { useLiveDictation } from "../../hooks/useLiveDictation";
import type { DictationLive } from "../../hooks/useVoiceTypes";
import type { WorkIntent } from "../../app/workIntent";
import type { QueuedMessage } from "../../hooks/useMessageQueue";

const WORK_INTENT_HINT: Record<WorkIntent, string> = {
  ask: "Consulta: un agente lee el repo y contesta, sin tocar nada. Tocá para que sea un cambio.",
  change: "Cambio: el equipo investiga, implementa y revisa; pide permiso antes de escribir. Tocá para que sea una consulta.",
};

const _CANVAS_VERBS = [
  "crea", "creá", "hace", "hacé", "haz", "genera", "generá", "armá", "arma",
  "diseñá", "diseña", "disena", "construí", "construi", "prototip", "mostrame",
  "mostrá", "mostra", "build", "make", "create", "design",
];
const _CANVAS_NOUNS = [
  "web", "app", "landing", "sitio", "tienda", "ecommerce", "página", "pagina",
  "componente", "interfaz", "formulario", "calculadora", "juego", "game", "html",
  "dashboard", "tablero",
];

/** Whether the draft asks to build/show something the canvas would render. */
function wantsCanvasIntent(text: string): boolean {
  const t = text.toLowerCase();
  if (t.includes("canvas") || t.includes("prototipo")) return true;
  return (
    _CANVAS_VERBS.some((v) => t.includes(v)) &&
    _CANVAS_NOUNS.some((n) => t.includes(n))
  );
}

export type ComposerMode = "chat" | "work";

/** Last path segment, for the folder line and the placeholder. */
function folderNameOf(path: string | null): string | null {
  return path ? folderName(path) : null;
}

/** Greeting for the empty session, by hour of the day (0-23). */
export function greetingFor(hour: number): string {
  if (hour >= 6 && hour < 13) return "Buenos días";
  if (hour >= 13 && hour < 20) return "Buenas tardes";
  return "Buenas noches";
}

interface ChatComposerProps {
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
  /** Con un panel abierto (navegador, compu, código), el input le habla a ese panel. */
  placeholderOverride?: string;
  /** When the session is empty the composer centers itself vertically. */
  hasMessages: boolean;
  isThinking: boolean;
  /** Mientras contesta, el botón de enviar es un cuadrado que la para (Lucas, 8/11, como Claude). */
  onStop?: () => void;
  /** Qué para ese botón: la respuesta del chat, o la tarea de Work que está corriendo. */
  stopLabel?: string;
  isSpeaking: boolean;
  isDictating: boolean;
  voiceMode: boolean;
  onDictate: (onText: (text: string) => void, live: DictationLive) => void;
  onCancelSpeech: () => void;
  /** Tocar los ojos mientras habla: corta la voz y lo que faltaba de la respuesta. */
  onStopSpeaking?: () => void;
  onToggleVoice: () => void;
  bubbleState: BubbleState;
  bubbleAmplitude: number;
  /** Native screen sharing owns the one system-level sphere. */
  hideVoiceScreen?: boolean;
  /** The "+" creation menu, wired by ChatPanel (owns the side-panel state). */
  creationMenu: ReactNode;
  /** El badge de las tareas de la corrida de Work (`useRunTasks`): va en la fila de abajo, como en el Editor. */
  runBadge?: ReactNode;
  /** Chat (default) or Work: in Work mode the message is a job over a folder of this computer. */
  mode?: ComposerMode;
  onModeChange?: (mode: ComposerMode) => void;
  /** Folder for Work mode (absolute path, or the editor project), or null until chosen. */
  workFolder?: string | null;
  /** "picked" from the disk, or "editor" when "Omitir" fell back to the project open in the editor. */
  workFolderSource?: "picked" | "editor" | null;
  onPickFolder?: () => void;
  /** "Omitir": work on the project open in the editor instead of picking a folder. */
  onSkipFolder?: () => void;
  onClearFolder?: () => void;
  /** Work: si el pedido es una consulta (leer y contestar) o un cambio; el chip lo muestra y lo da vuelta. */
  workIntent?: WorkIntent;
  onToggleWorkIntent?: () => void;
  /** The model switcher strip, wired by ChatPanel (owns model selection props). */
  modelSelect: ReactNode;
  /** La foto que espera en el input hasta mandar el mensaje. */
  photo?: PhotoAttachment | null;
  onEditPhoto?: () => void;
  onRemovePhoto?: () => void;
  onPastePhoto?: (file: File) => void;
  /** Lo que se escribió mientras pensaba o trabajaba: sale solo, en orden, cuando termine. */
  queued?: readonly QueuedMessage[];
  onRemoveQueued?: (id: string) => void;
  /** Lo saca de la cola y lo vuelve a la caja para corregirlo. */
  onEditQueued?: (id: string) => void;
}

/** The input row: dictation feedback, textarea, creation menu, model strip, mic/share and send/voice screen. */
export function ChatComposer({
  draft,
  setDraft,
  onSubmit,
  hasMessages,
  isThinking,
  onStop,
  stopLabel = "Detener respuesta",
  isSpeaking,
  isDictating,
  voiceMode,
  onDictate,
  onCancelSpeech,
  onStopSpeaking,
  onToggleVoice,
  bubbleState,
  bubbleAmplitude,
  hideVoiceScreen = false,
  creationMenu,
  queued = [],
  onRemoveQueued,
  onEditQueued,
  runBadge,
  mode = "chat",
  onModeChange,
  workFolder = null,
  workFolderSource = null,
  onPickFolder,
  onSkipFolder,
  onClearFolder,
  workIntent,
  onToggleWorkIntent,
  modelSelect,
  placeholderOverride,
  photo = null,
  onEditPhoto,
  onRemovePhoto,
  onPastePhoto,
}: ChatComposerProps) {
  const dictation = useLiveDictation(draft, setDraft);
  const toggleDictation = () => {
    if (!isDictating) dictation.begin();
    onDictate(dictation.onText, dictation.live);
  };
  // Enter a mitad del dictado corta el micrófono; mandar ahora perdería el final de la frase.
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    if (dictation.isBusy()) {
      event.preventDefault();
      if (isDictating) toggleDictation();
      return;
    }
    return onSubmit(event);
  };
  const workFolderName = folderNameOf(workFolder);
  const isWork = mode === "work";
  // Work sin carpeta elegida: falta el proyecto, y la bandeja lo avisa en `warn`.
  const faltaProyecto = isWork && !workFolderName;
  const canvasIntent = wantsCanvasIntent(draft);
  const placeholder = placeholderOverride ?? (!isWork
    ? "Escribí un mensaje..."
    : workFolderName
      ? `¿Qué hago en ${workFolderName}?`
      : "Elegí un proyecto o carpeta y decime qué hacer…");
  // Hover de los botones de la bandeja: ahí el fondo de la bandeja YA es
  // bg-field, así que un hover:bg-field no se notaría — sube a bg-composer.
  const folderLink = "rounded-md px-1.5 py-0.5 text-ink-soft transition hover:bg-composer hover:text-ink";
  return (
    <div className={`px-4 pb-9 pt-2 ${hasMessages ? "" : "my-auto"}`}>
      {!hasMessages && (
        // Daimon al lado del saludo, el monitorcito de siempre: quieto salvo que
        // escuche o piense. Sin `follow`, que con el cursor encima cuesta CPU en WebKitGTK.
        <h1 className="mx-auto mb-5 flex w-full max-w-2xl items-center justify-center gap-3 text-2xl font-light tracking-tight text-ink">
          <CrtMonitor state={bubbleState} size={44} className="shrink-0" />
          {greetingFor(new Date().getHours())}
        </h1>
      )}
      {/* Detrás de la caja sólo vive la bandeja (carpeta de
          Work y chip Canvas, abajo): apagadas, sin blur ni degradados propios, y
          metidas por detrás — la caja queda en `relative z-10` y las bandejas
          en `relative z-0`, así que sólo asoman por fuera. Siguen sin salir de
          los tokens del tema: si alguien vuelve a colgar una capa decorativa
          acá, lo agarra el test "la parte de atrás del input es sobria". La única
          excepción es el humo, que existe sólo con el micrófono abierto. */}
      <div className="relative mx-auto w-full max-w-2xl">
        <VoiceSmoke active={isDictating || (voiceMode && bubbleState === "listening")} level={bubbleAmplitude} />
        <div className="relative z-10">
          <ComposerShell
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={handleSubmit}
            pending={dictation.pending}
            placeholder={placeholder}
            className="max-w-2xl"
            above={
              queued.length > 0 || (photo && onEditPhoto && onRemovePhoto) ? (
                <>
                  {queued.length > 0 && (
                    <QueuedList items={queued} onRemove={onRemoveQueued} onEdit={onEditQueued} />
                  )}
                  {photo && onEditPhoto && onRemovePhoto && (
                    <PhotoThumb src={photoSrc(photo)} onEdit={onEditPhoto} onRemove={onRemovePhoto} />
                  )}
                </>
              ) : undefined
            }
            onPasteImage={onPastePhoto}
            // The "+" and the Chat | Work pill share the bottom row, after the
            // textarea (`order-1`) and before the actions (`order-3 ml-auto`).
            leading={
              <div className="order-2 flex shrink-0 items-center gap-1.5">
                {creationMenu}
                {onModeChange && (
                  // Pieza estándar: Chat/Work es un `Segmented` en modo radio y
                  // forma pill, con un único indicador que viaja. Conserva el
                  // `role=radiogroup` y el aria-label que leen los tests.
                  <Segmented
                    value={mode}
                    options={[
                      { value: "chat", label: "Chat" },
                      { value: "work", label: "Work" },
                    ]}
                    onChange={onModeChange}
                    variant="radio"
                    shape="pill"
                    size="sm"
                    aria-label="Modo del mensaje"
                    className="order-3 shrink-0"
                  />
                )}
                {runBadge && <span className="order-4 flex shrink-0">{runBadge}</span>}
              </div>
            }
            actions={
              // `min-w-0` y sin `shrink-0`: con el canvas abierto la columna del chat
              // se angosta, y una fila que no puede encogerse se sale de la caja
              // redondeada — el último botón quedaba flotando afuera. Lo que cede es
              // el selector de modelo (ya trunca su texto); los botones no.
              <div className="order-3 ml-auto flex min-w-0 grow basis-0 items-center justify-end gap-2">
                {isSpeaking && (
                  <button
                    type="button"
                    onClick={onCancelSpeech}
                    className="press shrink-0 text-xs text-ink-faint hover:text-ink-soft"
                  >
                    Cortar
                  </button>
                )}

                {/* `min-w-0 shrink` para que ceda espacio cuando la columna se
                    angosta, pero SIN `overflow-hidden`: el desplegable del modelo
                    sube desde acá (`absolute bottom-full`, ~341px) y un recorte en
                    esta caja de 32px se lo come entero — se dibujaba, pero el clic
                    lo recibía el fondo invisible que cierra el menú. El truncado no
                    lo necesita: ModelSelect ya trunca su propia etiqueta. */}
                <div className="min-w-0 shrink">{modelSelect}</div>

                <DictateButton
                  onClick={toggleDictation}
                  isDictating={isDictating}
                  level={bubbleAmplitude}
                  title="Dictar mensaje (voz a texto)"
                />
                {/* Pensando y con algo escrito: enviar lo deja en cola, y Detener sigue al lado. */}
                {isThinking && onStop && <StopButton label={stopLabel} onStop={onStop} />}
                {isThinking && onStop && !(draft.trim() || photo) ? null : draft.trim() || photo ? (
                  <button
                    type="submit"
                    disabled={isSpeaking}
                    // Sólido invertido: en tema oscuro claro sobre oscuro y al revés
                    // en el claro, siempre desde los tokens del tema. El violeta del
                    // botón anterior no salía de la paleta de daimon — era un
                    // degradado propio que no acompañaba a ninguno de los temas.
                    data-send-button
                    className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key hover:opacity-85 disabled:opacity-40"
                    title={isThinking ? "Sale cuando termine (Enter)" : "Enviar (Enter)"}
                    aria-label={isThinking ? "Dejar en cola" : "Enviar mensaje"}
                  >
                    <EnterIcon size={17} />
                  </button>
                ) : !hideVoiceScreen ? (
                  <VoiceEyesButton
                    voiceMode={voiceMode}
                    onToggleVoice={onToggleVoice}
                    onStopSpeaking={onStopSpeaking ?? onCancelSpeech}
                    bubbleState={bubbleState}
                    bubbleAmplitude={bubbleAmplitude}
                  />
                ) : null}
              </div>
            }
          />
        </div>

        <ComposerTray
          side="bottom"
          open={isWork || canvasIntent}
          tone={faltaProyecto ? "warn" : "neutral"}
        >
          {(isWork || canvasIntent) && (
            <div className="flex items-center gap-1">
              {isWork && (
                <>
                  {/* Like the line under Claude's composer: "Proyecto o carpeta · Omitir". */}
                  <IconFolder
                    size={14}
                    // `warn` tiñe sólo el borde de la bandeja y este icono.
                    // Rojo por tema: `text-red-300` sólo se leía sobre oscuro.
                    className={`mr-1 shrink-0 ${faltaProyecto ? "text-red-600 dark:text-red-300" : "text-ink-muted"}`}
                  />
                  {workFolderName ? (
                    <>
                      {workFolderSource === "editor" && <span className="shrink-0">Proyecto del editor:</span>}
                      <button type="button" onClick={onPickFolder} title={workFolder ?? undefined} className={`${folderLink} min-w-0 truncate`}>
                        {workFolderName}
                      </button>
                      <span aria-hidden="true">·</span>
                      <button type="button" onClick={onClearFolder} className={folderLink}>Quitar</button>
                      {workIntent && onToggleWorkIntent && draft.trim() && (
                        <>
                          <span aria-hidden="true">·</span>
                          {/* Lo detectó Daimon del texto; tocarlo lo corrige para este pedido. */}
                          <button
                            type="button"
                            onClick={onToggleWorkIntent}
                            title={WORK_INTENT_HINT[workIntent]}
                            className={folderLink}
                          >
                            {workIntent === "ask" ? "Consulta" : "Cambio"}
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={onPickFolder} className={folderLink}>Proyecto o carpeta</button>
                      <span aria-hidden="true">·</span>
                      <button type="button" onClick={onSkipFolder} className={folderLink}>Omitir</button>
                    </>
                  )}
                </>
              )}
              {canvasIntent && (
                <span
                  className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-indigo-300/30 bg-indigo-400/10 px-2.5 py-1 text-xs font-medium text-indigo-200"
                  title="Tu mensaje va a renderizarse en el canvas"
                >
                  <IconLayoutDashboard size={13} stroke={1.75} />
                  Canvas
                </span>
              )}
            </div>
          )}
        </ComposerTray>
      </div>

    </div>
  );
}

/** Los mensajes en cola, arriba del texto: cada uno se puede corregir (vuelve a la caja) o quitar. */
function QueuedList({
  items,
  onRemove,
  onEdit,
}: {
  items: readonly QueuedMessage[];
  onRemove?: (id: string) => void;
  onEdit?: (id: string) => void;
}) {
  return (
    <ul aria-label="Mensajes en cola" className="mb-1 flex flex-col divide-y divide-edge/60">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-2 py-1.5 text-sm">
          <span className="shrink-0 text-[11px] uppercase tracking-wide text-ink-faint">
            {item.mode === "work" ? "En cola · Work" : "En cola"}
            {item.photo ? " · con foto" : ""}
          </span>
          <span className="min-w-0 flex-1 truncate text-ink-soft" title={item.text}>
            {item.text}
          </span>
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(item.id)}
              className="press shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-faint hover:bg-field hover:text-ink"
              aria-label={`Corregir: ${item.text}`}
            >
              Corregir
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(item.id)}
              className="press shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-faint hover:bg-field hover:text-ink"
              aria-label={`Quitar de la cola: ${item.text}`}
            >
              ✕
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
