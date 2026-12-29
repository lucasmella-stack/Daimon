import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { botMessageTime, type ArtifactData, type ChatMessageRecord } from "@daimon/core";
import { useRouter } from "expo-router";
import { IconLayoutDashboard, IconMenu2 } from "@tabler/icons-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useBots } from "../../src/bots/BotsProvider";
import { DEFAULT_SHELL } from "../../src/bots/monitors";
import { useEyeStyle } from "../../src/settings/eyeStyleStore";
import { pickPhoto, type PhotoSource } from "../../src/bots/photo";
import { useDictation } from "../../src/bots/useDictation";
import { CanvasSheet } from "../../src/canvas/CanvasSheet";
import { canvasDraft, splitAnswer } from "../../src/canvas/canvasPage";
import { useVoiceChat } from "../../src/bots/useVoiceChat";
import {
  AttachButton,
  AttachMenu,
  Composer,
  EyesKey,
  MicKey,
  PhotoChip,
  SendKey,
  StopKey,
  VoiceStageText,
} from "../../src/components/Composer";
import { ModelPicker } from "../../src/components/ModelPicker";
import { AnswerActions } from "../../src/components/AnswerActions";
import { AppPanel } from "../../src/components/AppPanel";
import { Markup } from "../../src/components/Markup";
import { eyeColorOf, ThinkingIndicator } from "../../src/components/ThinkingIndicator";
import { KeyButton, MonitorAvatar, T } from "../../src/components/ui";
import { useSmoothReveal } from "../../src/components/useSmoothReveal";
import { useStickToBottom } from "../../src/components/useStickToBottom";
import { onStandbyAnswering, standbyAnswering } from "../../src/relay/standby";
import { useDaimonChatContext } from "../../src/daimon/DaimonChatProvider";
import { useMessageQueue } from "../../src/daimon/useMessageQueue";
import { QueuedList } from "../../src/components/QueuedList";
import { colors, ICON_STROKE, radius } from "../../src/theme";
import { VoiceMonitor } from "../../src/components/VoiceMonitor";


/**
 * La pestaña Daimon: la última charla, lista para escribir. El menú abre el panel con lo reciente,
 * como la barra de la PC.
 */
export default function DaimonChatScreen() {
  const { chat, draft, setDraft } = useDaimonChatContext();
  const eyes = useEyeStyle();
  const router = useRouter();
  const [canvas, setCanvas] = useState<ArtifactData | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const bots = useBots();
  // Ya no hay barra de abajo: lo que un bot dijo solo se avisa con un punto en el botón del menú.
  const botsUnread = (bots.creator?.unread ?? 0) + bots.bots.reduce((total, bot) => total + (bot.unread ?? 0), 0) > 0;
  // La charla sigue al texto nuevo mientras la persona no suba a leer.
  const bottom = useStickToBottom();
  const fromServer = useSyncExternalStore(onStandbyAnswering, standbyAnswering);


  const lastAnswerId = [...chat.view.messages].reverse().find((message) => message.role === "assistant")?.id;
  const empty = chat.view.messages.length === 0 && !chat.view.streaming && !chat.busy && !chat.loading;
  // Contestando, lo que se manda espera en la cola y sale solo al terminar (como el escritorio).
  const canSend = draft.trim().length > 0 || photo !== null;
  const queue = useMessageQueue({
    busy: chat.busy,
    chatId: chat.activeId,
    deliver: async (message) => {
      bottom.follow();
      return (await chat.send(message.text, message.image)).sent;
    },
    onReturned: (items) => {
      // Lo que no salió vuelve a la caja, en orden, sin pisar lo que ya se estaba escribiendo.
      const texts = items.map((item) => item.text.trim()).filter(Boolean).join("\n\n");
      setDraft((current) => [texts, current.trim()].filter(Boolean).join("\n\n"));
      const image = items.find((item) => item.image)?.image ?? null;
      if (image) setPhoto((current) => current ?? image);
      setNotice("No salió lo que estaba en cola: quedó en la caja.");
    },
  });
  // Un prototipo que está llegando no se muestra como código: se avisa y al final queda su botón.
  const arriving = splitAnswer(chat.view.streaming);
  const streaming = useSmoothReveal(arriving.prose);

  // Los ojos: la charla por voz con Daimon, la misma de los bots. La respuesta la dice la voz local.
  const replyChat = useRef<string | null>(null);
  const voice = useVoiceChat({
    speechPath: (replyId) => `/v1/chats/${encodeURIComponent(replyChat.current ?? "")}/messages/${replyId}/speech`,
    send: async (text) => {
      bottom.follow();
      const { reply } = await chat.send(text);
      replyChat.current = reply?.chat_id ?? null;
      return reply;
    },
    onError: setNotice,
  });
  const voiceOn = voice.stage !== "off";
  const hasText = draft.trim().length > 0;

  const onDictated = useCallback((text: string) => setDraft((current) => (current.trim() ? `${current.trim()} ${text}` : text)), [setDraft]);
  const dictation = useDictation({ onText: onDictated, onError: setNotice });

  const send = () => {
    if (!canSend) return;
    bottom.follow();
    const text = draft;
    const image = photo;
    setDraft("");
    setPhoto(null);
    setNotice(null);
    if (chat.busy) {
      queue.enqueue(text, image);
      return;
    }
    // Si no salió (ocupada, sin conexión), el texto y la foto vuelven a la caja en vez de perderse;
    // si ya se escribió otra cosa mientras tanto, no se pisa.
    void chat.send(text, image).then(({ sent }) => {
      if (sent) return;
      setDraft((current) => current || text);
      setPhoto((current) => current ?? image);
    });
  };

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

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        {/* Arriba, flotando sobre la charla y sin barra: sólo el menú, como en las apps de IA (la charla nueva está adentro). */}
        <View style={styles.float} pointerEvents="box-none">
          {/* Lo que sube al scrollear se esfuma antes de llegar a los botones: detrás de ellos es liso
              (con un fondo a medias, el texto se leía encima del menú). */}
          <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none" preserveAspectRatio="none" viewBox="0 0 1 1">
            <Defs>
              <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={colors.surface} stopOpacity={1} />
                <Stop offset="0.74" stopColor={colors.surface} stopOpacity={1} />
                <Stop offset="1" stopColor={colors.surface} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="1" height="1" fill="url(#fade)" />
          </Svg>
          <KeyButton label={botsUnread ? "Abrir el panel, un bot dejó algo sin leer" : "Abrir el panel"} plain onPress={() => setPanelOpen(true)}>
            <IconMenu2 size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
            {botsUnread && <View style={styles.menuDot} />}
          </KeyButton>
        </View>

        <ScrollView
          ref={bottom.scroll}
          style={styles.flex}
          contentContainerStyle={[styles.thread, empty && styles.threadEmpty]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={bottom.onScroll}
          onContentSizeChange={bottom.onContentSizeChange}
        >
          {empty && (
            <View style={styles.hello}>
              <MonitorAvatar eyeStyle={eyes} shellColor={DEFAULT_SHELL} size={96} />
              <T style={styles.helloText}>¿En qué te ayudo?</T>
            </View>
          )}
          {chat.loading && chat.view.messages.length === 0 && (
            <T accessibilityLiveRegion="polite" style={styles.status}>
              Abriendo la última charla…
            </T>
          )}
          {chat.view.messages.map((message) => (
            <Turn
              key={message.id}
              message={message}
              onOpenCanvas={setCanvas}
              onRate={() => chat.remember(message)}
              // Reintentar, sólo la última respuesta y con la charla quieta: es la única que se puede rehacer.
              onRetry={message.id === lastAnswerId && !chat.busy ? () => void chat.retry() : undefined}
            />
          ))}
          {streaming || arriving.artifacts.length > 0 ? (
            <View style={styles.botTurn}>
              {streaming ? <Markup text={streaming} style={styles.replyText} writing /> : null}
              {arriving.artifacts.length > 0 && (
                <T accessibilityLiveRegion="polite" style={styles.status}>
                  Armando el prototipo…
                </T>
              )}
            </View>
          ) : (
            chat.busy && <ThinkingIndicator eyeColor={eyeColorOf(eyes)} />
          )}
          {chat.error && (
            <View style={styles.errorRow}>
              <T style={styles.error}>{chat.error}</T>
              <Pressable accessibilityRole="button" onPress={() => void chat.refresh()} style={styles.ghost}>
                <T style={{ fontSize: 13 }}>Reintentar</T>
              </Pressable>
            </View>
          )}
        </ScrollView>

        <View style={styles.dock}>
          {fromServer && (
            <T accessibilityLiveRegion="polite" style={styles.notice}>
              Tu PC está apagada: contesta el servidor.
            </T>
          )}
          {notice && (
            <T accessibilityLiveRegion="polite" style={styles.notice}>
              {notice}
            </T>
          )}
          {/* La voz avanzada: Daimon grande en el medio, arriba de la caja (como el escritorio). */}
          {voiceOn && <VoiceMonitor stage={voice.stage} onClose={() => void voice.toggle()} />}
          {/* El menú del `+` sale arriba de la caja, como el desplegable del escritorio. */}
          {attachOpen && (
            <AttachMenu
              onPick={(source) => void attach(source)}
              onCanvas={() => {
                setAttachOpen(false);
                setDraft(canvasDraft);
              }}
              onCode={() => {
                setAttachOpen(false);
                router.push("/codigo/nueva");
              }}
            />
          )}
          <Composer
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={send}
            dictating={dictation}
            placeholder="Preguntar a Daimon"
            replaceInput={voiceOn ? <VoiceStageText stage={voice.stage} name="Daimon" onPress={() => void voice.toggle()} /> : undefined}
            above={
              <>
                <QueuedList
                  items={queue.items}
                  onEdit={(id) => {
                    const taken = queue.take(id);
                    if (!taken) return;
                    setDraft((current) => (current.trim() ? `${taken.text}\n\n${current}` : taken.text));
                    if (taken.image) setPhoto((current) => current ?? taken.image);
                  }}
                  onRemove={queue.remove}
                />
                {photo && <PhotoChip uri={photo} onRemove={() => setPhoto(null)} />}
              </>
            }
            leading={<AttachButton label="Crear o adjuntar" open={attachOpen} onPress={() => setAttachOpen((open) => !open)} />}
            actions={
              <>
                {voiceOn ? null : (
                  <>
                    {/* El modelo al lado del micrófono, como en la caja del escritorio. */}
                    <ModelPicker
                      value={chat.choice}
                      catalog={chat.catalog}
                      onOpen={chat.refreshCatalog}
                      onChange={chat.setChoice}
                      label="Modelo de Daimon"
                      style={styles.picker}
                      above
                    />
                    <MicKey stage={dictation.stage} onPress={() => void dictation.toggle()} />
                  </>
                )}
                {/* Contestando, detener (en el lugar de enviar, como el escritorio); con algo para mandar, la
                    tecla de enviar; si no, los ojos de la voz. */}
                {/* Contestando con algo escrito: detener y, al lado, dejarlo en cola (como el escritorio). */}
                {chat.busy && !voiceOn && (hasText || photo) && (
                  <StopKey label="Detener respuesta" onPress={() => void chat.stop()} />
                )}
                {(hasText || photo) && !voiceOn ? (
                  // Mientras se dicta no se manda: saldría sin el final de la frase.
                  <SendKey disabled={!canSend || dictation.stage !== "idle"} onPress={send} queue={chat.busy} />
                ) : chat.busy && !voiceOn ? (
                  <StopKey label="Detener respuesta" onPress={() => void chat.stop()} />
                ) : (
                  // Con el dictado grabando no se abre la voz: serían dos micrófonos a la vez.
                  <EyesKey
                    on={voiceOn}
                    disabled={dictation.stage !== "idle"}
                    eyeStyle={eyes}
                    onPress={() => void voice.toggle()}
                  />
                )}
              </>
            }
          />
        </View>
      </KeyboardAvoidingView>
      <CanvasSheet artifact={canvas} onClose={() => setCanvas(null)} />

      <AppPanel open={panelOpen} onClose={() => setPanelOpen(false)} />
    </SafeAreaView>
  );
}

function Turn({
  message,
  onOpenCanvas,
  onRate,
  onRetry,
}: {
  message: ChatMessageRecord;
  onOpenCanvas: (artifact: ArtifactData) => void;
  onRate: () => Promise<boolean>;
  onRetry?: () => void;
}) {
  if (message.status === "failed") {
    return (
      <View style={styles.botTurn}>
        <T style={styles.error}>No pude contestar. {message.error}</T>
        {onRetry && <AnswerActions text={message.error} onRetry={onRetry} />}
      </View>
    );
  }
  const time = botMessageTime(message.created_at);
  if (message.role === "user") {
    return (
      <View style={styles.userTurn}>
        <View style={styles.userBubble}>
          <T selectable style={styles.bubbleText}>
            {message.content}
          </T>
        </View>
        {time ? <T style={styles.time}>{time}</T> : null}
      </View>
    );
  }
  const { prose, artifacts } = splitAnswer(message.content);
  return (
    <View style={styles.botTurn}>
      {prose ? <Markup text={prose} style={styles.replyText} /> : null}
      {artifacts.map((artifact, index) => (
        <Pressable
          key={`${artifact.id}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={`Ver prototipo: ${artifact.title}`}
          onPress={() => onOpenCanvas(artifact)}
          style={({ pressed }) => [styles.canvasKey, pressed && { opacity: 0.7 }]}
        >
          <IconLayoutDashboard size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
          <T numberOfLines={1} style={styles.canvasText}>
            {artifact.title === "Vista previa" ? "Ver prototipo" : artifact.title}
          </T>
        </Pressable>
      ))}
      {/* Los botones del escritorio, con la hora al final. */}
      <AnswerActions
        text={message.content}
        time={time}
        speechPath={`/v1/chats/${encodeURIComponent(message.chat_id)}/messages/${encodeURIComponent(message.id)}/speech`}
        onRate={onRate}
        onRetry={onRetry}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  menuDot: {
    position: "absolute",
    top: 9,
    right: 8,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  float: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 18,
  },
  // Arriba deja lugar a los botones que flotan.
  thread: { paddingHorizontal: 18, paddingTop: 68, paddingBottom: 16, gap: 16 },
  threadEmpty: { flexGrow: 1, justifyContent: "center" },
  hello: { alignItems: "center", gap: 14, paddingHorizontal: 20 },
  helloText: { fontSize: 14.5, lineHeight: 22, color: colors.inkMuted, textAlign: "center" },
  // La respuesta de Daimon va sin globo, como en el escritorio; lo de la persona lo lleva.
  replyText: { fontSize: 15, lineHeight: 24, color: colors.ink },
  userTurn: { alignSelf: "flex-end", maxWidth: "86%", alignItems: "flex-end", gap: 4 },
  botTurn: { alignSelf: "flex-start", maxWidth: "92%", gap: 4, paddingHorizontal: 2 },
  userBubble: {
    backgroundColor: colors.userBubble,
    borderRadius: radius.card,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  bubbleText: { fontSize: 15, lineHeight: 23, color: colors.ink },
  time: { fontSize: 11, color: colors.inkFaint, paddingHorizontal: 2 },
  status: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 2 },
  errorRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 2 },
  error: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: colors.danger, paddingHorizontal: 2 },
  ghost: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
  },
  canvasKey: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginVertical: 4,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
  },
  canvasText: { flexShrink: 1, fontSize: 14 },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10, gap: 6 },
  notice: { fontSize: 12.5, color: colors.inkMuted, paddingHorizontal: 8 },
  picker: { flexShrink: 1, alignSelf: "center" },
});
