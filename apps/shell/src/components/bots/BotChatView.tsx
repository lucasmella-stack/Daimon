import { useEffect, useRef, useState, type FormEvent } from "react";
import { IconArchive, IconDeviceDesktop, IconPlus } from "@tabler/icons-react";
import { KEEP_GOING, openRequestId, tidyMission, type BubbleState } from "@daimon/core";

import { CREATOR_NAME, CREATOR_THREAD, type BotChanges, type BotDraft, type BotMessage } from "../../app/botsApi";
import { photoSrc, readImageFile, type PhotoAttachment } from "../../app/photoAttachment";
import type { BotsApi } from "../../hooks/useBots";
import { useLiveDictation } from "../../hooks/useLiveDictation";
import { useSmoothReveal } from "../../hooks/useSmoothReveal";
import type { VoiceTarget } from "../../hooks/useVoiceOrchestration";
import type { DictationLive } from "../../hooks/useVoiceTypes";
import { BrandMark } from "../BrandMark";
import { MessageBubble } from "../chat/MessageBubble";
import { ComposerShell } from "../composer/ComposerShell";
import { DictateButton } from "../composer/DictateButton";
import { PhotoThumb } from "../composer/PhotoThumb";
import { VoiceEyesButton } from "../composer/VoiceEyesButton";
import { VoiceSmoke } from "../composer/VoiceSmoke";
import { EnterIcon } from "../icons/EnterIcon";
import { Button } from "../ui/panel";
import { BotAvatar } from "./BotAvatar";
import { BotComputerPanel } from "./BotComputerPanel";
import { BotProfilePanel } from "./BotProfilePanel";
import { BotJobsMenu } from "./BotJobsMenu";
import { BotMailProposal } from "./BotMailProposal";
import { BotConnectMenu } from "./BotConnectMenu";
import { BotBarButton } from "./BotBar";
import { BotModelPicker } from "./BotModelPicker";
import { BotVoiceStatus } from "./BotVoiceStatus";
import { chatTimeline } from "./chatTimeline";
import { botMessageTime } from "./botTime";

/** Lo que el host le acepta a un bot (`MessageCreate.image`): png, jpeg o webp, hasta 8 MB. */
const BOT_PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const BOT_PHOTO_MAX_BYTES = 8 * 1024 * 1024;

/** A cuántos píxeles del final se considera que la persona sigue "al fondo". */
const NEAR_BOTTOM_PX = 80;
/** Con la charla abierta y quieta, cada cuánto se relee por si el bot dijo algo solo. */
const IDLE_RELOAD_MS = 15_000;

/** Qué está haciendo el bot mientras usa una herramienta, en palabras de persona. */
// Una por herramienta de bot (Lucas, 9/11, idea de OpenBot): las cuida `tests/test_bots_step_labels.py`.
const STEP_LABELS: Record<string, string> = {
  crear_bot: "Preparando la ficha…",
  editar_bot: "Cambiando…",
  programar: "Programando…",
  ver_programadas: "Mirando lo programado…",
  quitar_programada: "Quitando la programada…",
  historial_buscar: "Buscando en la charla…",
  historial_leer: "Releyendo la charla…",
  calcular: "Haciendo la cuenta…",
  buscar_correo: "Buscando en el correo…",
  leer_correo: "Leyendo un correo…",
  leer_hilo: "Leyendo la conversación…",
  leer_adjunto: "Abriendo un adjunto…",
  ver_etiquetas: "Mirando las etiquetas…",
  crear_etiqueta: "Creando una etiqueta…",
  ordenar_correos: "Ordenando correos…",
  proponer_envio: "Preparando un correo para que lo apruebes…",
  crear_borrador: "Escribiendo un borrador…",
  editar_borrador: "Corrigiendo el borrador…",
  ver_borradores: "Mirando los borradores…",
  ver_filtros: "Mirando los filtros…",
  crear_filtro: "Creando un filtro…",
  borrar_filtro: "Borrando un filtro…",
  estado_servidores: "Mirando los servidores…",
  ver_proyecto: "Mirando un proyecto…",
  ver_incidentes: "Mirando los incidentes…",
  proponer_accion: "Proponiendo una acción para que la apruebes…",
  pantalla_ver: "Mirando su computadora…",
  pantalla_clic: "Haciendo clic en su computadora…",
  pantalla_escribir: "Escribiendo en su computadora…",
  pantalla_teclas: "Apretando teclas en su computadora…",
  pantalla_desplazar: "Bajando por la pantalla…",
  pedir_control: "Pidiéndote que tomes su computadora…",
  boveda_lista: "Mirando su bóveda…",
  boveda_escribir: "Entrando con una clave de su bóveda…",
};

/** La voz de la app, prestada a la charla del bot: el dictado y la voz avanzada. */
export interface BotChatVoice {
  voiceMode: boolean;
  onToggleVoice: () => void;
  /** Apaga la voz avanzada (al irse de los bots con ella prendida). */
  stopVoice: () => void;
  isDictating: boolean;
  onDictate: (onText: (text: string) => void, live: DictationLive) => void;
  /** Mientras la charla esté abierta, lo que se dice en voz avanzada va al bot y no al chat. */
  setVoiceTarget: (target: VoiceTarget | null) => void;
  bubbleState: BubbleState;
  bubbleAmplitude: number;
}

/**
 * La conversación con un bot, o con el creador de bots (Mr. Bot Boss).
 *
 * Misma estructura en los dos casos: quién es arriba, la charla en el medio y la
 * caja abajo. En el hilo del creador aparecen además las fichas que Daimon
 * propuso: un bot existe recién cuando se confirma la suya.
 */
export function BotChatView({ bots, voice }: { bots: BotsApi; voice?: BotChatVoice }) {
  const [draft, setDraft] = useState("");
  // Su computadora al costado: se abre desde el encabezado y no viaja a la charla de otro bot.
  const [pcOpen, setPcOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // La foto que viaja con el próximo mensaje (el `+` o pegar): es de esta charla, no de la siguiente.
  const [photo, setPhoto] = useState<PhotoAttachment | null>(null);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dictation = useLiveDictation(draft, setDraft);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isCreator = bots.activeThread === CREATOR_THREAD;
  const bot = bots.activeBot;
  // El creador se llama como diga el host (Mr. Bot Boss); lleva la cara de Daimon.
  const name = isCreator ? (bots.creator?.name ?? CREATOR_NAME) : (bot?.name ?? "Bot");
  const archived = Boolean(bot?.archived);
  // El hilo es de un bot que todavía no se conoce (la lista no cargó): no se sabe
  // si existe ni si está archivado, así que no se le escribe.
  const unknownBot = !isCreator && !bot;
  // La charla sigue al texto nuevo sólo si la persona ya estaba al fondo: si subió
  // a leer, cada trozo que llega no la arrastra de vuelta.
  const stickRef = useRef(true);

  useEffect(() => {
    stickRef.current = true;
    setPhoto(null);
    setPhotoProblem(null);
    setPcOpen(false);
  }, [bots.activeThread]);

  // El selector dice con qué se va a contestar: se relee al abrir la charla, que pudo cambiar en Cerebro.
  const { refreshModels } = bots;
  useEffect(refreshModels, [refreshModels]);

  // El bot pidió que tomes su computadora (una clave, un pago…): se abre al costado.
  useEffect(() => {
    if (bots.computerRequest) setPcOpen(true);
  }, [bots.computerRequest]);

  const attachPhoto = async (file: File) => {
    setPhotoProblem(null);
    if (!BOT_PHOTO_TYPES.includes(file.type)) return setPhotoProblem("Esa foto no se puede mandar: tiene que ser PNG, JPEG o WebP.");
    if (file.size > BOT_PHOTO_MAX_BYTES) return setPhotoProblem("Esa foto pesa más de 8 MB: probá con una más chica.");
    const read = await readImageFile(file);
    if (read) setPhoto(read);
    else setPhotoProblem("No pude leer esa foto.");
  };

  // Con la charla a la vista: lo que el bot dice solo (el reloj, pieza 4) aparece, y
  // lo nuevo deja de serlo.
  const { reloadThread, markRead, busy } = bots;
  useEffect(() => {
    if (busy) return;
    const timer = window.setInterval(() => void reloadThread(), IDLE_RELOAD_MS);
    return () => window.clearInterval(timer);
  }, [reloadThread, busy, bots.activeThread]);
  const unread = isCreator ? (bots.creator?.unread ?? 0) : (bot?.unread ?? 0);
  useEffect(() => {
    if (unread > 0) void markRead(bots.activeThread);
  }, [unread, markRead, bots.activeThread, bots.messages.length]);

  // Lo que el bot contesta se escribe de a poco, como en el chat: también la respuesta que llegó
  // de un saque (un modelo rápido, o un turno sin trozos), que antes aparecía de golpe.
  const freshReply =
    !bots.streaming && bots.freshReplyId ? bots.messages.find((m) => m.id === bots.freshReplyId) : undefined;
  const revealed = useSmoothReveal(bots.streaming || freshReply?.content || "");

  useEffect(() => {
    const node = scrollRef.current;
    if (node && stickRef.current) node.scrollTop = node.scrollHeight;
  }, [bots.activeThread, bots.messages, revealed, bots.busy, bots.drafts, bots.turnError, bots.queued, bots.proposals]);

  // La voz avanzada le habla al hilo abierto. Al irse de los bots se apaga: si siguiera,
  // lo que se diga caería en el chat principal sin que la persona lo note.
  const sendRef = useRef(bots.send);
  sendRef.current = bots.send;
  const voiceModeRef = useRef(voice?.voiceMode ?? false);
  voiceModeRef.current = voice?.voiceMode ?? false;
  // `stopVoice` es otra función en cada render de la app: como dependencia del efecto, su
  // limpieza correría en cada render y cortaría la voz apenas arranca.
  const stopVoiceRef = useRef(voice?.stopVoice);
  stopVoiceRef.current = voice?.stopVoice;
  const setVoiceTarget = voice?.setVoiceTarget;
  useEffect(() => {
    if (!setVoiceTarget) return;
    setVoiceTarget((text) => {
      stickRef.current = true;
      return sendRef.current(text);
    });
    return () => {
      setVoiceTarget(null);
      if (voiceModeRef.current) stopVoiceRef.current?.();
    };
  }, [setVoiceTarget]);

  // El dictado vive en la app, no en esta caja: si sigue prendido al irse, escucharía para nadie.
  const dictateRef = useRef({ voice, dictation });
  dictateRef.current = { voice, dictation };
  useEffect(
    () => () => {
      const { voice: current, dictation: live } = dictateRef.current;
      if (current?.isDictating) current.onDictate(live.onText, live.live);
    },
    [],
  );

  const onScroll = () => {
    const node = scrollRef.current;
    if (node) stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM_PX;
  };

  if (bots.available === false) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-ink-soft">No pude hablar con los bots.</p>
        {bots.listError && <p className="max-w-md text-xs text-ink-faint">{bots.listError}</p>}
        <Button onClick={() => void bots.refresh()}>Reintentar</Button>
      </div>
    );
  }

  const toggleDictation = () => {
    if (!voice) return;
    if (!voice.isDictating) dictation.begin();
    voice.onDictate(dictation.onText, dictation.live);
  };

  // Con el bot contestando, lo escrito no se pierde: queda en la fila y sale cuando termine.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Enter a mitad del dictado corta el micrófono; mandar ahora perdería el final de la frase.
    if (dictation.isBusy()) {
      if (voice?.isDictating) toggleDictation();
      return;
    }
    const text = draft.trim();
    if ((!text && !photo) || unknownBot) return;
    // Una foto no espera en fila (ver `useBots.send`): con el bot contestando, se queda en la caja.
    if (photo && bots.busy) return;
    stickRef.current = true;
    setDraft("");
    setPhoto(null);
    if (photo) void bots.send(text, photoSrc(photo));
    else void bots.send(text);
  };

  const lastTurn = [...bots.messages].reverse().find((message) => message.role !== "event");
  const empty = bots.messages.length === 0 && !bots.busy && !bots.loadingMessages;

  return (
    <div className="flex min-h-0 w-full flex-1">
    <div className={`daimon-chat-shell relative flex min-h-0 min-w-0 flex-col ${pcOpen || profileOpen ? "flex-[2] min-w-[22rem]" : "w-full flex-1"}`}>
      {/* `@container/charla`: con la computadora abierta la charla se angosta y los rótulos quedan en íconos. */}
      <header className="@container/charla flex shrink-0 items-center gap-3 border-b border-edge px-4 py-3">
        {isCreator || !bot ? (
          <>
            {isCreator && <BrandMark className="h-9 w-9 shrink-0" />}
            <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{name}</h1>
          </>
        ) : (
          <button
            type="button"
            aria-pressed={profileOpen}
            aria-label={`Ficha de ${bot.name}`}
            title="Ver y editar el bot, sus archivos y su bóveda"
            onClick={() => {
              setProfileOpen((abierta) => !abierta);
              setPcOpen(false);
            }}
            className="-my-1 -ml-1 flex min-w-0 flex-1 items-center gap-3 rounded-md p-1 text-left transition hover:bg-field"
          >
            <BotAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={36} />
            <h1 className="min-w-0 truncate text-sm font-medium text-ink">{name}</h1>
          </button>
        )}
        {bot && !archived && (
          <BotConnectMenu bot={bot} onChange={(changes) => bots.updateBot(bot.id, changes)} />
        )}
        {bot && !archived && (
          <BotBarButton
            label="Computadora"
            pressed={pcOpen}
            ariaLabel={`Computadora de ${bot.name}`}
            icon={<IconDeviceDesktop size={14} className="opacity-70" />}
            onClick={() => {
              setPcOpen((abierta) => !abierta);
              setProfileOpen(false);
            }}
          />
        )}
        {bot && !archived && (
          <BotJobsMenu
            key={bot.id}
            bot={bot}
            onChangeCap={(cap) => bots.updateBot(bot.id, { daily_wakeups: cap })}
            onSchedule={(text) => void bots.send(`Programá esto: ${text}`)}
          />
        )}
        {bot &&
          (archived ? (
            <Button onClick={() => void bots.restore(bot.id)}>Restaurar</Button>
          ) : (
            <button
              type="button"
              onClick={() => void bots.archive(bot.id)}
              aria-label="Archivar"
              title="Archivar: su charla se conserva"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint transition hover:bg-field hover:text-ink"
            >
              <IconArchive size={15} stroke={1.75} />
            </button>
          ))}
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        data-bot-scroll=""
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {/* La línea del header y la barra de desplazamiento van de borde a borde; la charla, en su columna. */}
        <div data-bot-column="" className={`mx-auto w-full max-w-3xl space-y-3 px-4 py-4 ${empty ? "h-full" : ""}`}>
        {empty && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            {isCreator ? (
              <BrandMark className="h-[72px] w-[72px]" />
            ) : (
              bot && <BotAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={72} />
            )}
            <p className="max-w-sm text-sm text-ink-muted">
              {isCreator ? "Contame qué bot necesitás y te preparo su ficha." : bot && tidyMission(bot.mission).split("\n")[0]}
            </p>
          </div>
        )}

        {/* Cada correo propuesto va en su momento de la charla, no pegado a la caja. */}
        {chatTimeline(bots.messages, bots.proposals).map((entry, index) =>
          entry.kind === "proposal" ? (
            <BotMailProposal
              key={entry.proposal.id}
              proposal={entry.proposal}
              onApprove={bots.approveProposal}
              onDiscard={bots.discardProposal}
              onRefresh={bots.refreshProposals}
            />
          ) : (
            <TurnMessage
              key={entry.message.id}
              message={entry.message === freshReply ? { ...freshReply, content: revealed } : entry.message}
              writing={entry.message === freshReply && revealed.length < freshReply.content.length}
              index={index}
              onRetry={entry.message === lastTurn && bots.canRetry ? () => void bots.retry() : undefined}
            />
          ),
        )}

        {bots.streaming ? (
          <MessageBubble message={{ role: "assistant", content: revealed }} index={-1} writing />
        ) : (
          bots.busy && (
            <p role="status" className="animate-pulse px-1 text-xs text-ink-faint">
              {(bots.step && STEP_LABELS[bots.step]) || "Pensando…"}
            </p>
          )
        )}

        {bots.queued.map((text, index) => (
          <div key={`${index}:${text}`} data-queued="">
            <div className="opacity-60">
              <MessageBubble message={{ role: "user", content: text }} index={-1} />
            </div>
            <p className="mt-1 flex justify-end gap-2 px-1 text-2xs text-ink-faint">
              <span>Sale cuando {name} termine</span>
              <button type="button" onClick={() => bots.unqueue(index)} className="hover:text-ink-soft">
                Quitar
              </button>
            </p>
          </div>
        ))}


        {lastTurn?.role === "user" && bots.canRetry && (
          <RetryRow text="Quedó sin respuesta." onRetry={() => void bots.retry()} />
        )}

        {isCreator &&
          bots.drafts.map((pending) => (
            <DraftCard
              key={pending.id}
              draft={pending}
              disabled={bots.busy}
              onConfirm={() => void bots.confirmDraft(pending.id)}
              onDiscard={() => void bots.discardDraft(pending.id)}
            />
          ))}

        {bots.turnError && (
          <p role="alert" className="px-1 text-xs text-rose-300">
            {bots.turnError}
          </p>
        )}
        </div>
      </div>

      {archived ? (
        <p className="shrink-0 px-4 pb-5 pt-2 text-center text-xs text-ink-faint">
          {name} está archivado. Restauralo para volver a hablarle.
        </p>
      ) : (
        <div className="shrink-0 px-4 pb-5 pt-2">
          {voice?.voiceMode && <BotVoiceStatus name={name} state={voice.bubbleState} onStop={voice.onToggleVoice} />}
          {photoProblem && (
            <p role="alert" className="mx-auto mb-2 w-full max-w-2xl px-1 text-xs text-ink-muted">
              {photoProblem}
            </p>
          )}
          <div className="relative mx-auto w-full max-w-2xl">
            <VoiceSmoke
              active={Boolean(voice && (voice.isDictating || (voice.voiceMode && voice.bubbleState === "listening")))}
              level={voice?.bubbleAmplitude ?? 0}
            />
            <div className="relative z-10">
              <ComposerShell
                draft={draft}
                onDraftChange={setDraft}
                onSubmit={onSubmit}
                placeholder={`Preguntar a ${name}`}
                className="max-w-2xl"
                disabled={unknownBot}
                pending={dictation.pending}
                above={photo ? <PhotoThumb src={photoSrc(photo)} onRemove={() => setPhoto(null)} /> : undefined}
                onPasteImage={(file) => void attachPhoto(file)}
                // El mismo orden que la caja del teléfono: a la izquierda lo que agrega
                // (el `+`), a la derecha con qué piensa, dictar y mandar.
                leading={
                  <div className="order-2 flex shrink-0 items-center gap-1.5">
                    <input
                      ref={fileRef}
                      type="file"
                      accept={BOT_PHOTO_TYPES.join(",")}
                      hidden
                      aria-label="Elegir una foto"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        // Vaciado para que elegir otra vez la misma foto vuelva a avisar.
                        event.target.value = "";
                        if (file) void attachPhoto(file);
                      }}
                    />
                    <button
                      type="button"
                      disabled={unknownBot}
                      onClick={() => fileRef.current?.click()}
                      aria-label="Adjuntar una foto"
                      title="Adjuntar una foto"
                      className="press inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-edge hover:text-ink-soft disabled:pointer-events-none disabled:opacity-40"
                    >
                      <IconPlus size={19} stroke={1.75} aria-hidden />
                    </button>
                  </div>
                }
                actions={
                  <div className="order-3 ml-auto flex min-w-0 grow basis-0 items-center justify-end gap-2">
                    {/* Con qué piensa: el bot, con el suyo; Mr. Bot Boss, con el general (el de Cerebro → Modelos). */}
                    {(isCreator || bot) && (
                      <BotModelPicker
                        value={isCreator ? bots.settings : bot && { model: bot.model, effort: bot.effort }}
                        catalog={bots.catalog}
                        onOpen={bots.refreshModels}
                        label={`Modelo de ${name}`}
                        onChange={(next) => {
                          if (isCreator) void bots.setSettings(next);
                          else if (bot) {
                            const changes: BotChanges = {};
                            if (next.model !== bot.model) changes.model = next.model;
                            if (next.effort !== bot.effort) changes.effort = next.effort;
                            if (Object.keys(changes).length) void bots.updateBot(bot.id, changes);
                          }
                        }}
                      />
                    )}
                    {voice && (
                      <DictateButton
                        onClick={toggleDictation}
                        isDictating={voice.isDictating}
                        level={voice.bubbleAmplitude}
                        title="Dictar mensaje (voz a texto)"
                      />
                    )}
                    {/* Como en el chat: con la caja vacía, la cara abre la voz avanzada con el bot. */}
                    {voice && !draft.trim() && !photo ? (
                      <VoiceEyesButton
                        voiceMode={voice.voiceMode}
                        onToggleVoice={voice.onToggleVoice}
                        bubbleState={voice.bubbleState}
                        bubbleAmplitude={voice.bubbleAmplitude}
                      />
                    ) : (
                      <button
                        type="submit"
                        disabled={(!draft.trim() && !photo) || unknownBot || Boolean(photo && bots.busy)}
                        data-send-button
                        className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key hover:opacity-85 disabled:opacity-40"
                        title={
                          photo && bots.busy
                            ? `La foto sale cuando ${name} termine de contestar`
                            : bots.busy
                              ? `Enviar (sale cuando ${name} termine)`
                              : "Enviar (Enter)"
                        }
                        aria-label="Enviar mensaje"
                      >
                        <EnterIcon size={17} />
                      </button>
                    )}
                  </div>
                }
              />
            </div>
          </div>
        </div>
      )}
    </div>
    {profileOpen && bot && !archived && (
      <BotProfilePanel bot={bot} onSave={(changes) => bots.updateBot(bot.id, changes)} onClose={() => setProfileOpen(false)} />
    )}
    {pcOpen && bot && !archived && (
      <BotComputerPanel
        botId={bot.id}
        botName={bot.name}
        requestAt={bots.computerRequest?.at ?? null}
        onDone={() => {
          // Si la tomaste por tu cuenta, no hay nada que avisarle.
          if (openRequestId(bots.messages)) void bots.send(KEEP_GOING);
        }}
        onClose={() => setPcOpen(false)}
      />
    )}
    </div>
  );
}

function TurnMessage({
  message,
  index,
  writing,
  onRetry,
}: {
  message: BotMessage;
  index: number;
  writing: boolean;
  onRetry?: () => void;
}) {
  if (message.role === "event") {
    return <p className="text-center text-2xs text-ink-faint">{message.content}</p>;
  }
  if (message.status === "failed") {
    return <RetryRow text={`No pude contestar. ${message.error}`} onRetry={onRetry} />;
  }
  const time = botMessageTime(message.created_at);
  return (
    <div>
      <MessageBubble message={{ role: message.role, content: message.content }} index={index} writing={writing} />
      {time && (
        // La hora, debajo y del lado de quien habló.
        <p className={`mt-1 px-1 text-2xs text-ink-faint ${message.role === "user" ? "text-right" : ""}`}>{time}</p>
      )}
    </div>
  );
}

function RetryRow({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 px-1 text-xs text-rose-300">
      <span className="min-w-0 flex-1 break-words">{text}</span>
      {onRetry && <Button onClick={onRetry}>Reintentar</Button>}
    </div>
  );
}

/** La ficha de un bot propuesto: lo que va a ser, y los dos botones que deciden. */
function DraftCard({
  draft,
  disabled,
  onConfirm,
  onDiscard,
}: {
  draft: BotDraft;
  disabled: boolean;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  return (
    <section
      aria-label={`Ficha de ${draft.name}`}
      className="flex max-w-[82%] items-start gap-3 rounded-xl border border-edge bg-field px-4 py-3"
    >
      <BotAvatar eyeStyle={draft.eye_style} shellColor={draft.shell_color} size={48} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink">{draft.name}</p>
        <p className="mt-0.5 whitespace-pre-line text-xs leading-5 text-ink-muted">{tidyMission(draft.mission)}</p>
        <div className="mt-2.5 flex items-center gap-2">
          <Button variant="primary" disabled={disabled} onClick={onConfirm}>
            Crear bot
          </Button>
          <Button variant="ghost" disabled={disabled} onClick={onDiscard}>
            Descartar
          </Button>
        </div>
      </div>
    </section>
  );
}
