import { useCallback, useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import {
  botMessageTime,
  CREATOR_NAME,
  CREATOR_THREAD,
  type BotChanges,
  type BotDraft,
  type BotMessage,
  isBadProposalStatus,
  MAX_TIMER_MS,
  proposalArgs,
  proposalReadText,
  proposalDate,
  proposalStatusText,
  proposalTitle,
  shownProposalStatus,
  type MailProposal,
  type MailProposalStatus,
  openRequestId,
  requestedControl,
  tidyMission,
} from "@daimon/core";
import {
  IconChevronLeft,
  IconDots,
  IconFolder,
} from "@tabler/icons-react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { useBots } from "../../src/bots/BotsProvider";
import { APPROVE_FROM_DEV } from "../../src/bots/client";
import { DEFAULT_EYES, DEFAULT_SHELL } from "../../src/bots/monitors";
import { takeForChat } from "../../src/bots/pendingSay";
import { askForNotices } from "../../src/bots/useBotNotices";
import { useBotThread, type ProposalOutcome } from "../../src/bots/useBotThread";
import { useDictation } from "../../src/bots/useDictation";
import { useVoiceChat } from "../../src/bots/useVoiceChat";
import { pickPhoto, type PhotoSource } from "../../src/bots/photo";
import { AnswerActions } from "../../src/components/AnswerActions";
import { BotSheet } from "../../src/components/BotSheet";
import {
  AttachButton,
  AttachMenu,
  Composer,
  EyesKey,
  MicKey,
  PhotoChip,
  SendKey,
  VoiceStageText,
} from "../../src/components/Composer";
import { ComputerRequest, PastComputerRequest } from "../../src/components/ComputerRequest";
import { Markup } from "../../src/components/Markup";
import { ModelPicker, type ModelChoice } from "../../src/components/ModelPicker";
import { eyeColorOf, ThinkingIndicator } from "../../src/components/ThinkingIndicator";
import { BotMenu } from "../../src/components/BotMenu";
import { useSmoothReveal } from "../../src/components/useSmoothReveal";
import { useStickToBottom } from "../../src/components/useStickToBottom";
import { KeyButton, MonitorAvatar, T } from "../../src/components/ui";
import { colors, font, ICON_STROKE, mono, radius } from "../../src/theme";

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

/** Qué pasa en la charla por voz, en la caja de texto. */
/**
 * La conversación con un bot, o con Mr. Bot Boss, el que los crea: quién es
 * arriba, la charla en el medio y la caja abajo. En el hilo de Mr. Bot Boss
 * aparecen además las fichas que propuso: un bot existe recién cuando se confirma
 * la suya.
 *
 * Es la vista de bots del escritorio llevada al teléfono: la respuesta del bot va
 * sin globo, lo de la persona en un globo con borde, y las teclas son cuadradas
 * de esquinas suaves.
 */
export default function BotChat() {
  const router = useRouter();
  const { thread: threadId } = useLocalSearchParams<{ thread: string }>();
  const bots = useBots();
  const thread = useBotThread(threadId);
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  /** La foto que va con el próximo mensaje, como data URL. */
  const [photo, setPhoto] = useState<string | null>(null);
  /** Aviso corto sobre la caja, cuando se toca algo que todavía no hace nada. */
  const [notice, setNotice] = useState<string | null>(null);
  // La charla sigue al texto nuevo mientras la persona no suba a leer.
  const bottom = useStickToBottom();

  const isCreator = threadId === CREATOR_THREAD;
  const bot = [...bots.bots, ...bots.archived].find((candidate) => candidate.id === threadId) ?? null;
  // El creador se llama como diga el host (Mr. Bot Boss); lleva la cara de Daimon.
  const name = isCreator ? (bots.creator?.name ?? CREATOR_NAME) : (bot?.name ?? "");
  const archived = Boolean(bot?.archived);
  // Todavía no se sabe qué bot es (la lista no cargó): no se le escribe.
  const unknownBot = !isCreator && !bot;
  const hasText = draft.trim().length > 0;
  const canSend = (hasText || photo !== null) && !thread.busy && !unknownBot;

  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

  // El micrófono: lo dicho cae en la caja para revisarlo; no se manda solo.
  const dictation = useDictation({
    onText: (text) => setDraft((current) => (current.trim() ? `${current.trimEnd()} ${text}` : text)),
    onError: setNotice,
  });

  // Los ojos: la charla por voz. Lo dicho se manda solo y la respuesta se dice en voz alta.
  const voice = useVoiceChat({
    speechPath: (replyId) => `/v1/bots/${encodeURIComponent(threadId)}/messages/${replyId}/speech`,
    send: async (text) => {
      bottom.follow();
      return (await thread.send(text)).reply;
    },
    onError: setNotice,
  });
  const voiceOn = voice.stage !== "off";

  // Cada bot piensa con su modelo y su esfuerzo; Mr. Bot Boss, con los generales (los de Ajustes).
  const choice: ModelChoice | null = isCreator ? bots.settings : bot && { model: bot.model, effort: bot.effort };
  const changeModel = async (next: ModelChoice) => {
    if (isCreator) return bots.setSettings(next);
    if (!bot) return;
    // Sólo viaja lo que cambió: dos cambios seguidos no se pisan con el valor viejo del otro.
    const changes: BotChanges = {};
    if (next.model !== bot.model) changes.model = next.model;
    if (next.effort !== bot.effort) changes.effort = next.effort;
    if (Object.keys(changes).length === 0) return;
    const problem = await bots.updateBot(bot.id, changes);
    if (problem) setNotice(problem);
  };

  useEffect(() => {
    // La lista de bots ya no es una pantalla (vive en el panel): un bot borrado vuelve al inicio.
    if (thread.missing) router.replace("/");
  }, [router, thread.missing]);

  // Con la charla abierta, lo que el bot dijo solo ya se está leyendo: el punto de la lista se va.
  const markRead = useRef(bots.markRead);
  markRead.current = bots.markRead;
  const unread = isCreator ? (bots.creator?.unread ?? 0) : (bot?.unread ?? 0);
  useEffect(() => {
    if (unread > 0) void markRead.current(threadId);
  }, [threadId, unread, thread.messages.length]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  const send = () => {
    if (!canSend) return;
    askForNotices();
    const text = draft.trim();
    bottom.follow();
    setDraft("");
    setPhoto(null);
    // Si no salió (ocupado, sin conexión), el texto y la foto vuelven a la caja; sin pisar lo que ya se escribió.
    void thread.send(text, photo).then(({ sent }) => {
      if (sent) return;
      setDraft((current) => current || text);
      setPhoto((current) => current ?? photo);
    });
  };

  /** Algo que no sale de la caja: que siga con su computadora, o una tarea para programar. */
  const say = (text: string) => {
    bottom.follow();
    void thread.send(text).then(({ sent }) => {
      if (!sent) setDraft((current) => current || text);
    });
  };

  // El "+": una foto de la galería o de la cámara, que viaja con el próximo mensaje.
  const attach = async (source: PhotoSource) => {
    setAttachOpen(false);
    try {
      const picked = await pickPhoto(source);
      if (!picked) return;
      if (picked.ok) setPhoto(picked.dataUrl);
      else setNotice(picked.reason);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "No se pudo abrir la foto.");
    }
  };

  const streaming = useSmoothReveal(thread.streaming);
  const lastTurn = [...thread.messages].reverse().find((message) => message.role !== "event");
  const openRequest = openRequestId(thread.messages);
  const empty = thread.messages.length === 0 && !thread.busy && !thread.loading;

  // Lo que se dejó para decirle desde su escritorio o sus programadas sale al volver acá, si está libre.
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    if (!focused || thread.loading || thread.busy || !bot || archived) return;
    const text = takeForChat(threadId, openRequest !== null);
    if (text) say(text);
  });

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.bar}>
          <KeyButton label="Volver" plain onPress={back}>
            <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          {/* Quién es: sólo la pantallita y el nombre, sin recuadro. En un bot, tocarlo abre su pantalla. */}
          <Pressable
            accessibilityRole={bot ? "button" : "header"}
            accessibilityLabel={bot ? `${name}: ver el bot` : name}
            disabled={!bot}
            onPress={() => bot && router.push({ pathname: "/bot/[bot]", params: { bot: bot.id } })}
            hitSlop={8}
            style={({ pressed }) => [styles.who, pressed && { opacity: 0.6 }]}
          >
            <MonitorAvatar
              eyeStyle={bot?.eye_style ?? DEFAULT_EYES}
              shellColor={bot?.shell_color ?? DEFAULT_SHELL}
              size={30}
            />
            <T weight="medium" numberOfLines={1} style={styles.whoName}>
              {name}
            </T>
          </Pressable>
          {bot && !bot.archived && (
            // Su carpeta y su computadora: lo que el bot guardó, sin ir a la PC.
            <KeyButton label={`Carpeta de ${name}`} plain onPress={() => router.push({ pathname: "/carpeta/[bot]", params: { bot: bot.id } })}>
              <IconFolder size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
            </KeyButton>
          )}
          {bot && (
            <KeyButton label="Opciones" plain onPress={() => setMenuOpen((current) => !current)}>
              <IconDots size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
            </KeyButton>
          )}
        </View>

        <BotMenu
          bot={menuOpen ? bot : null}
          onClose={() => setMenuOpen(false)}
          onEdit={() => setSheetOpen(true)}
          // Eliminado, su charla ya no existe: se vuelve a la lista.
          onDeleted={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
        {bots.listError && bot && <T style={styles.menuError}>{bots.listError}</T>}

        <ScrollView
          ref={bottom.scroll}
          style={styles.flex}
          contentContainerStyle={[styles.thread, empty && styles.threadEmpty]}
          keyboardShouldPersistTaps="handled"
          onScroll={bottom.onScroll}
          scrollEventThrottle={32}
          onContentSizeChange={bottom.onContentSizeChange}
        >
          {empty && (
            <View style={styles.hello}>
              <MonitorAvatar
                eyeStyle={bot?.eye_style ?? DEFAULT_EYES}
                shellColor={bot?.shell_color ?? DEFAULT_SHELL}
                size={88}
              />
              <T style={styles.helloText}>
                {isCreator ? "Contame qué bot necesitás y te preparo su ficha." : bot && tidyMission(bot.mission).split("\n")[0]}
              </T>
            </View>
          )}

          {thread.messages.map((message) =>
            bot && !archived && message.id === openRequest ? (
              <ComputerRequest
                key={message.id}
                botId={bot.id}
                name={name}
                reason={requestedControl(message) ?? ""}
                busy={thread.busy}
                onContinue={say}
              />
            ) : (
              <Turn
                key={message.id}
                message={message}
                threadId={threadId}
                onRetry={message === lastTurn && thread.canRetry ? () => void thread.retry() : undefined}
              />
            ),
          )}

          {streaming ? (
            <View style={styles.botTurn}>
              <Markup text={streaming} style={styles.botText} writing />
            </View>
          ) : (
            thread.busy && (
              <ThinkingIndicator
                eyeColor={eyeColorOf(bot?.eye_style ?? DEFAULT_EYES)}
                label={thread.step ? STEP_LABELS[thread.step] : null}
              />
            )
          )}

          {lastTurn?.role === "user" && thread.canRetry && (
            <RetryRow text="Quedó sin respuesta." onRetry={() => void thread.retry()} />
          )}

          {thread.proposals.map((proposal) => (
            <MailProposalCard
              key={proposal.id}
              proposal={proposal}
              onApprove={thread.approveProposal}
              onDiscard={thread.discardProposal}
            />
          ))}

          {isCreator &&
            bots.drafts.map((pending) => (
              <DraftCard
                key={pending.id}
                draft={pending}
                disabled={thread.busy}
                onConfirm={async () => {
                  const botId = await bots.confirmDraft(pending.id);
                  if (botId) router.replace({ pathname: "/chat/[thread]", params: { thread: botId } });
                }}
                onDiscard={() => void bots.discardDraft(pending.id)}
              />
            ))}

          {(thread.turnError || bots.listError) && (
            <T accessibilityRole="alert" style={styles.error}>
              {thread.turnError ?? bots.listError}
            </T>
          )}
        </ScrollView>

        {archived ? (
          <T style={styles.archived}>{name} está archivado. Restauralo para volver a hablarle.</T>
        ) : (
          <View style={styles.dock}>
            {notice && (
              <T accessibilityLiveRegion="polite" style={styles.notice}>
                {notice}
              </T>
            )}
            {/* El menú del `+` sale arriba de la caja, como el desplegable del escritorio. */}
            {attachOpen && <AttachMenu onPick={(source) => void attach(source)} />}
            <Composer
              draft={draft}
              onDraftChange={setDraft}
              dictating={dictation}
              onSubmit={send}
              placeholder={`Preguntar a ${name}`}
              editable={!unknownBot}
              replaceInput={
                voiceOn ? <VoiceStageText stage={voice.stage} name={name} onPress={() => void voice.toggle()} /> : undefined
              }
              above={photo && <PhotoChip uri={photo} onRemove={() => setPhoto(null)} />}
              leading={<AttachButton open={attachOpen} onPress={() => setAttachOpen((open) => !open)} />}
              actions={
                <>
                  {voiceOn ? null : (
                    <>
                      {/* El modelo al lado del micrófono, como en la caja del escritorio. */}
                      {(isCreator || bot) && (
                        <ModelPicker
                          value={choice}
                          catalog={bots.catalog}
                          onOpen={bots.refreshCatalog}
                          onChange={(next) => void changeModel(next)}
                          label={`Modelo de ${name}`}
                          style={styles.picker}
                          above
                        />
                      )}
                      <MicKey stage={dictation.stage} onPress={() => void dictation.toggle()} />
                    </>
                  )}
                  {/* Con algo para mandar, la tecla de enviar; si no, los ojos de la voz. Como en el escritorio. */}
                  {(hasText || photo) && !voiceOn ? (
                    // Mientras se dicta no se manda: saldría sin el final de la frase.
                    <SendKey disabled={!canSend || dictation.stage !== "idle"} onPress={send} />
                  ) : (
                    <EyesKey
                      on={voiceOn}
                      disabled={unknownBot || dictation.stage !== "idle"}
                      eyeStyle={bot?.eye_style ?? DEFAULT_EYES}
                      onPress={() => void voice.toggle()}
                    />
                  )}
                </>
              }
            />
          </View>
        )}
      </KeyboardAvoidingView>

      {sheetOpen && bot && (
        <BotSheet
          bot={bot}
          onClose={() => setSheetOpen(false)}
          onSave={(changes) => bots.updateBot(bot.id, changes)}
        />
      )}
    </SafeAreaView>
  );
}

function Turn({ message, threadId, onRetry }: { message: BotMessage; threadId: string; onRetry?: () => void }) {
  const reason = requestedControl(message);
  if (reason !== null) return <PastComputerRequest reason={reason} />;
  if (message.role === "event") return <T style={styles.event}>{message.content}</T>;
  if (message.status === "failed") return <RetryRow text={`No pude contestar. ${message.error}`} onRetry={onRetry} />;
  const time = botMessageTime(message.created_at);
  if (message.role === "user") {
    return (
      <View style={styles.userTurn}>
        <View style={[styles.userBubble, styles.fill]}>
          <T selectable style={styles.bubbleText}>
            {message.content}
          </T>
        </View>
        {time ? <T style={styles.time}>{time}</T> : null}
      </View>
    );
  }
  return (
    <View style={styles.botTurn}>
      <Markup text={message.content} style={styles.botText} />
      {/* Los botones del escritorio: copiar, leer (con la voz del bot) y, si se puede, reintentar. */}
      <AnswerActions
        text={message.content}
        time={time}
        speechPath={`/v1/bots/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(message.id)}/speech`}
        onRetry={onRetry}
      />
    </View>
  );
}

function RetryRow({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <View style={styles.retryRow} accessibilityRole="alert">
      <T style={styles.retryText}>{text}</T>
      {onRetry && (
        <Pressable accessibilityRole="button" onPress={onRetry} style={styles.ghost}>
          <T weight="medium" style={{ fontSize: 14 }}>
            Reintentar
          </T>
        </Pressable>
      )}
    </View>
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
    <View style={styles.card} accessibilityLabel={`Ficha de ${draft.name}`}>
      <MonitorAvatar eyeStyle={draft.eye_style} shellColor={draft.shell_color} size={56} />
      <View style={styles.cardText}>
        <T weight="medium" numberOfLines={1} style={{ fontSize: 16 }}>
          {draft.name}
        </T>
        <T numberOfLines={4} style={styles.cardMission}>
          {tidyMission(draft.mission)}
        </T>
        <View style={styles.cardActions}>
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={onConfirm}
            style={[styles.primary, disabled && { opacity: 0.4 }]}
          >
            <T weight="bold" style={{ color: colors.surface, fontSize: 14 }}>
              Crear bot
            </T>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={disabled} onPress={onDiscard} style={styles.ghostPlain}>
            <T style={{ color: colors.inkMuted, fontSize: 14 }}>Descartar</T>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

/**
 * El correo que un bot propuso, para que la persona lo mire. Muestra lo que el host guardó: cuenta, a quién,
 * copia, asunto, el cuerpo entero y el vencimiento. Sólo se puede descartar desde el teléfono; Enviar aparece
 * únicamente en la vista de desarrollo (`APPROVE_FROM_DEV`), con la cabecera que pone Metro.
 */
function MailProposalCard({
  proposal,
  onApprove,
  onDiscard,
}: {
  proposal: MailProposal;
  onApprove: (proposal: MailProposal) => Promise<ProposalOutcome>;
  onDiscard: (proposal: MailProposal) => Promise<string | null>;
}) {
  // La hora que manda para saber si venció: un temporizador la mueve al llegar el vencimiento.
  const [ahora, setAhora] = useState(() => Date.now());
  const status: MailProposalStatus = shownProposalStatus(proposal, ahora);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Un segundo toque antes de que el render apague el botón no manda otro pedido.
  const sendingRef = useRef(false);

  useEffect(() => {
    if (proposal.status !== "pending" || !proposal.expires_at) return;
    const espera = Date.parse(proposal.expires_at) - Date.now();
    if (Number.isNaN(espera) || espera <= 0) return;
    const timer = setTimeout(() => setAhora(Date.now()), Math.min(espera, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [proposal.status, proposal.expires_at, ahora]);

  if (status === "discarded") return <T style={styles.mailCompact}>{proposalStatusText(proposal, "discarded")}</T>;
  const isMcp = proposal.kind === "mcp";

  const enviar = () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    void onApprove(proposal).then((resultado) => {
      if (resultado.error) setError(resultado.error);
      // Un corte que la relectura no confirmó como pendiente deja Enviar apagado: no se sabe si salió.
      if (resultado.reintentable) {
        sendingRef.current = false;
        setSending(false);
      }
    });
  };

  const descartar = () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    void onDiscard(proposal).then((motivo) => {
      if (motivo) setError(motivo);
      sendingRef.current = false;
      setSending(false);
    });
  };

  const pending = status === "pending";
  const bad = isBadProposalStatus(status);

  return (
    <View
      style={styles.mail}
      accessibilityLabel={isMcp ? `Acción propuesta: ${proposal.tool} en ${proposal.server_label ?? "un servicio"}` : `Correo propuesto a ${proposal.to}`}
    >
      <View style={styles.mailHead}>
        <T style={styles.mailTitle}>{proposalTitle(proposal)}</T>
        <T selectable weight="medium" style={styles.mailTo}>
          {isMcp ? proposal.tool : proposal.to}
        </T>
      </View>

      {isMcp ? (
        <>
          {proposal.tool_description ? <T style={styles.mailMuted}>{proposal.tool_description}</T> : null}
          {/* Lo que cambia al aprobar (en la PC), a la vista: como en el escritorio. */}
          {proposalReadText(proposal) ? <T style={styles.mailMuted}>{proposalReadText(proposal)}</T> : null}
          {/* Los argumentos enteros: es lo que se aprobaría. */}
          <T selectable style={[styles.mailBody, styles.mono]}>
            {proposalArgs(proposal)}
          </T>
        </>
      ) : (
        <>
          <View style={styles.mailFields}>
            <MailField label="Desde" value={proposal.account} />
            {proposal.cc.length > 0 && <MailField label="Cc" value={proposal.cc.join(", ")} />}
            <MailField label="Asunto" value={proposal.subject} />
          </View>

          {/* El cuerpo entero: el hilo ya tiene desplazamiento, así que nada se corta sin que la persona lo vea. */}
          <T selectable style={styles.mailBody}>
            {proposal.body}
          </T>
        </>
      )}

      {pending && proposal.expires_at && <T style={styles.mailMuted}>Vence el {proposalDate(proposal.expires_at)}</T>}

      {pending && (
        <View style={styles.mailActions}>
          {APPROVE_FROM_DEV && (
            <Pressable
              accessibilityRole="button"
              disabled={sending}
              onPress={enviar}
              style={[styles.primary, sending && { opacity: 0.4 }]}
            >
              <T weight="bold" style={{ color: colors.surface, fontSize: 14 }}>
                {isMcp ? "Aprobar" : "Enviar"}
              </T>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" disabled={sending} onPress={descartar} style={styles.ghostPlain}>
            <T style={{ color: colors.inkMuted, fontSize: 14 }}>Descartar</T>
          </Pressable>
        </View>
      )}
      {pending && !APPROVE_FROM_DEV && <T style={styles.mailMuted}>Por ahora se aprueba desde la compu.</T>}
      {error && (
        <T accessibilityRole="alert" style={styles.error}>
          {error}
        </T>
      )}

      {!pending && (
        <T accessibilityRole="text" style={bad ? [styles.mailStatus, styles.mailBad] : styles.mailStatus}>
          {proposalStatusText(proposal, status)}
        </T>
      )}
      {isMcp && proposal.result ? (
        <T selectable style={[styles.mailMuted, styles.mono]}>
          {proposal.result}
        </T>
      ) : null}
      {(status === "failed" || status === "outcome_unknown") && (
        <T style={styles.mailMuted}>
          {proposal.detail || (status === "failed" ? "El motivo quedó en la charla." : "")}
        </T>
      )}
    </View>
  );
}

function MailField({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.mailRow}>
      <T style={styles.mailLabel}>{label}</T>
      <T selectable style={styles.mailValue}>
        {value}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  // El nombre entra entero hasta la mitad de la barra; el modelo se achica en lo que queda.
  who: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, height: 44, paddingHorizontal: 2 },
  // Al lado del micrófono: si no entra, lo primero que se achica es el modelo.
  picker: { flexShrink: 1, alignSelf: "center" },
  whoName: { flexShrink: 1, fontSize: 15.5 },
  menuError: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 18, paddingBottom: 6 },
  thread: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 16, gap: 16 },
  threadEmpty: { flexGrow: 1, justifyContent: "center" },
  hello: { alignItems: "center", gap: 14, paddingHorizontal: 20 },
  helloText: { fontSize: 14.5, lineHeight: 22, color: colors.inkMuted, textAlign: "center" },
  // La respuesta del bot va sin globo, como en el escritorio: quién habla ya se
  // distingue porque lo de la persona sí lo lleva.
  botText: { fontSize: 15, lineHeight: 24, color: colors.ink },
  userBubble: {
    alignSelf: "flex-end",
    maxWidth: "86%",
    backgroundColor: colors.userBubble,
    borderRadius: radius.card,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  bubbleText: { fontSize: 15, lineHeight: 23, color: colors.ink },
  // La hora va debajo de cada mensaje, del lado de quien habló.
  userTurn: { alignSelf: "flex-end", maxWidth: "86%", alignItems: "flex-end", gap: 4 },
  botTurn: { alignSelf: "flex-start", maxWidth: "92%", gap: 4, paddingHorizontal: 2 },
  time: { fontSize: 11, color: colors.inkFaint, paddingHorizontal: 2 },
  // Adentro de su turno, el ancho ya lo pone el turno.
  fill: { maxWidth: "100%" },
  event: { fontSize: 11.5, color: colors.inkFaint, textAlign: "center" },
  error: { fontSize: 13, color: colors.danger, paddingHorizontal: 2 },
  retryRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 2 },
  retryText: { flex: 1, fontSize: 13, lineHeight: 19, color: colors.danger },
  ghost: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
  ghostPlain: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: radius.key },
  card: {
    flexDirection: "row",
    gap: 13,
    alignSelf: "flex-start",
    maxWidth: "96%",
    backgroundColor: colors.field,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
    padding: 14,
  },
  cardText: { flex: 1, minWidth: 0, gap: 3 },
  cardMission: { fontSize: 13, lineHeight: 20, color: colors.inkMuted },
  cardActions: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  // El correo propuesto: una sola tarjeta de ancho completo; sus datos van en filas, sin cajas adentro.
  mail: {
    gap: 12,
    alignSelf: "stretch",
    backgroundColor: colors.field,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
    padding: 14,
  },
  mailHead: { gap: 3 },
  mailTitle: { fontSize: 12, color: colors.inkFaint },
  mailTo: { fontSize: 16, color: colors.ink },
  mailFields: { gap: 5 },
  mailRow: { flexDirection: "row", gap: 12 },
  mailLabel: { width: 52, fontSize: 12.5, lineHeight: 18, color: colors.inkFaint },
  mailValue: { flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 18, color: colors.inkSoft },
  // El cuerpo va con una línea a la izquierda, como en el escritorio: sin caja.
  mailBody: {
    fontSize: 14.5,
    lineHeight: 22,
    color: colors.ink,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.edge,
    paddingLeft: 12,
  },
  mailMuted: { fontSize: 12.5, lineHeight: 18, color: colors.inkFaint },
  mailStatus: { fontSize: 13, lineHeight: 19, color: colors.inkMuted },
  mailBad: { color: colors.danger },
  mono: { fontFamily: mono.regular, fontSize: 12 },
  mailCompact: { fontSize: 12, color: colors.inkFaint, paddingHorizontal: 2 },
  mailActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  primary: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.key, backgroundColor: colors.ink },
  archived: { fontSize: 13, color: colors.inkFaint, textAlign: "center", paddingHorizontal: 24, paddingVertical: 18 },
  dock: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 10, gap: 6 },
  notice: { fontSize: 12, color: colors.inkMuted, textAlign: "center" },
});
