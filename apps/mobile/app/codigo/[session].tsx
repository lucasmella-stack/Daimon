import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type ScrollViewInstance } from "react-native";
import {
  botMessageTime,
  codeRunAnswer,
  codeRunState,
  codeRunWork,
  CONNECTORS,
  folderName,
  lastCodeChoice,
  type CodeChoice,
  type CodeModelCatalog,
  type CodeRunState,
  type CodeSessionDetail,
  type ConnectorId,
} from "@daimon/core";
import { IconMenu2, IconPencil } from "@tabler/icons-react-native";
import { useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { codeClient } from "../../src/bots/client";
import { useDictation } from "../../src/bots/useDictation";
import { attachmentErrorText, pickAttachment, type AttachmentSource } from "../../src/code/pickAttachment";
import { AnswerActions } from "../../src/components/AnswerActions";
import { CodeComposer, type CodeAttachmentChip } from "../../src/components/CodeComposer";
import { AppPanel } from "../../src/components/AppPanel";
import { LiveWork, RunWork } from "../../src/code/RunWork";
import { PaneToggles, SessionPaneView, type SessionPane } from "../../src/code/SessionPanes";
import { Markup } from "../../src/components/Markup";
import { KeyButton, T } from "../../src/components/ui";
import { colors, editor, font, ICON_STROKE, radius } from "../../src/theme";
import { repeat } from "../../src/daimon/repeat";

/** Mientras trabaja o espera, cada cuánto se relee la sesión. */
const POLL_MS = 4000;

const STATE_LABELS: Record<CodeRunState, string> = {
  working: "Trabajando en la PC…",
  waiting: "Pide aprobar algo. Aprobalo en la PC.",
  paused: "En pausa. Seguila en la PC.",
  done: "Listo.",
  failed: "No pudo terminar.",
  cancelled: "Se detuvo.",
};

/**
 * Una sesión de Código, desde el teléfono: lo que se pidió, en qué
 * está y lo que contestó. Se le puede pedir algo más cuando termina; aprobar se hace en la PC.
 * Se ve como la charla de Daimon: sin barras con borde, las respuestas con formato y
 * sus botones al pie, y la misma caja de escribir.
 */
export default function CodeSessionScreen() {
  const { session: sessionParam } = useLocalSearchParams<{ session: string }>();
  const sessionId = String(sessionParam ?? "");
  const [session, setSession] = useState<CodeSessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  // Una por pedido escrito: si se reintenta el mismo, el host no arma otra corrida.
  const requestKey = useRef<string | null>(null);
  const scroll = useRef<ScrollViewInstance | null>(null);
  // Lo elegido en la caja: arranca como la última corrida y después manda lo que se toque.
  const [choice, setChoice] = useState<CodeChoice | null>(null);
  const [catalog, setCatalog] = useState<CodeModelCatalog | null>(null);
  const [attachments, setAttachments] = useState<CodeAttachmentChip[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  // El panel lateral (el menú en lugar de volver), el panel de la sesión abierto y el título.
  const [panelOpen, setPanelOpen] = useState(false);
  const [pane, setPane] = useState<SessionPane | null>(null);
  const [titleFull, setTitleFull] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = useCallback(async () => {
    // Sin id, pedir `sessions/` trae la lista y se leería como una sesión vacía.
    if (!sessionId) {
      setError("Falta la sesión.");
      return;
    }
    try {
      setSession(await codeClient.fetchSession(sessionId));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshCatalog = useCallback(() => {
    codeClient
      .fetchModels()
      .then(setCatalog)
      .catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : String(cause)));
  }, []);
  useEffect(() => refreshCatalog(), [refreshCatalog]);

  // La primera vez que llega la sesión, la caja muestra cómo trabajó la última corrida.
  useEffect(() => {
    if (session && choice === null) setChoice(lastCodeChoice(session));
  }, [choice, session]);

  const onDictated = useCallback((text: string) => setDraft((current) => (current.trim() ? `${current.trim()} ${text}` : text)), []);
  const dictation = useDictation({ onText: onDictated, onError: setNotice });

  const attach = async (source: AttachmentSource) => {
    setNotice(null);
    let picked;
    try {
      picked = await pickAttachment(source);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    if (!picked) return;
    if ("error" in picked) {
      setNotice(picked.error);
      return;
    }
    const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    setAttachments((current) => [...current, { key, name: picked.name, id: null }]);
    try {
      const uploaded = await codeClient.uploadAttachment(picked.blob, picked.name);
      setAttachments((current) => current.map((item) => (item.key === key ? { ...item, id: uploaded.id } : item)));
    } catch (cause) {
      setAttachments((current) => current.filter((item) => item.key !== key));
      setNotice(attachmentErrorText(cause instanceof Error ? cause.message : String(cause)));
    }
  };

  // Los complementos se conectan en Ajustes de la PC; acá se dice dónde.
  const connector = (id: ConnectorId) => {
    const found = CONNECTORS.find((item) => item.id === id);
    setNotice(`${found?.label ?? id} se conecta en Daimon, en la PC: Cerebro → Conexiones.`);
  };

  const runs = [...(session?.runs ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const last = runs.at(-1);
  const lastState = last ? codeRunState(last) : null;
  const active = lastState === "working" || lastState === "waiting";

  useEffect(() => {
    if (!active) return;
    return repeat(load, POLL_MS);
  }, [active, load]);

  // Cambiar el nombre (mantener apretado el título): vacío o igual no se manda.
  const rename = async () => {
    const title = renaming?.trim() ?? "";
    setRenaming(null);
    setTitleFull(false);
    if (!session || !title || title === session.title) return;
    setSession({ ...session, title });
    try {
      await codeClient.renameSession(sessionId, title);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
      void load();
    }
  };

  const uploading = attachments.some((item) => item.id === null);
  const canSend = draft.trim().length > 0 && !active && !sending && !uploading && Boolean(session) && choice !== null;

  const stop = async () => {
    if (!last || stopping) return;
    setStopping(true);
    try {
      await codeClient.cancelRun(last.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStopping(false);
    }
  };

  const send = async () => {
    if (!canSend) return;
    const objective = draft.trim();
    setSending(true);
    setError(null);
    try {
      requestKey.current ??= `telefono-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const ids = attachments.flatMap((item) => (item.id ? [item.id] : []));
      await codeClient.continueSession(sessionId, objective, requestKey.current, choice ? { ...choice, attachmentIds: ids } : undefined);
      requestKey.current = null;
      setDraft("");
      setAttachments([]);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        {/* La barra de la sesión: el menú abre el panel (con esta sesión marcada), el
            título se ve entero al tocarlo y se edita manteniéndolo apretado, y a la derecha los paneles. */}
        <View style={styles.bar}>
          <KeyButton label="Abrir el panel" plain onPress={() => setPanelOpen(true)}>
            <IconMenu2 size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          {renaming !== null ? (
            <TextInput
              value={renaming}
              onChangeText={setRenaming}
              autoFocus
              selectTextOnFocus
              maxLength={300}
              accessibilityLabel="Nuevo nombre de la sesión"
              onSubmitEditing={() => void rename()}
              onBlur={() => void rename()}
              style={styles.titleInput}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${session?.title || "Código"}. Tocá para verlo entero; mantené apretado para cambiarlo`}
              onPress={() => setTitleFull((v) => !v)}
              onLongPress={() => session && setRenaming(session.title || "")}
              delayLongPress={450}
              style={styles.titleBox}
            >
              <T numberOfLines={titleFull ? undefined : 1} style={styles.title} accessibilityRole="header">
                {session?.title || "Código"}
              </T>
            </Pressable>
          )}
          {/* Abierto (o mientras se renombra), el título usa toda la barra, tapando los botones: así
              ocupa menos líneas. Ahí lo único que se ofrece es cambiarle el nombre. */}
          {titleFull && renaming === null ? (
            <KeyButton label="Cambiar el nombre" plain size={36} onPress={() => session && setRenaming(session.title || "")}>
              <IconPencil size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
            </KeyButton>
          ) : renaming === null ? (
            <PaneToggles open={pane} onToggle={(next) => setPane((current) => (current === next ? null : next))} />
          ) : null}
        </View>

        <View style={styles.flex}>
        <ScrollView
          ref={scroll}
          style={styles.flex}
          contentContainerStyle={styles.thread}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        >
          {runs.map((run) => {
            const state = codeRunState(run);
            const answer = codeRunAnswer(run);
            const work = codeRunWork(run);
            const time = botMessageTime(run.created_at);
            return (
              <View key={run.id} style={styles.turn}>
                <View style={styles.userTurn}>
                  <View style={styles.userBubble}>
                    <T selectable style={styles.bubbleText}>
                      {run.objective}
                    </T>
                  </View>
                  {time ? <T style={styles.time}>{time}</T> : null}
                </View>
                {state === "working" ? <LiveWork text={work.now || STATE_LABELS.working} /> : null}
                <RunWork work={work} />
                {answer ? (
                  <View style={styles.reply}>
                    <Markup text={answer} style={styles.replyText} writing={state === "working"} />
                    <AnswerActions text={answer} />
                  </View>
                ) : null}
                {/* Terminada y con respuesta, la respuesta lo dice todo: el estado sólo mientras falta algo. */}
                {state === "working" || (state === "done" && answer) ? null : (
                  <T
                    accessibilityLiveRegion="polite"
                    style={[styles.state, state === "waiting" && styles.waiting, state === "failed" && styles.bad]}
                  >
                    {/* Falló: el motivo que dio el host, que es lo que sirve; sin él, que no pudo. */}
                    {(state === "failed" && work.error) || STATE_LABELS[state]}
                  </T>
                )}
              </View>
            );
          })}
          {error && <T style={[styles.state, styles.bad]}>{error}</T>}
        </ScrollView>
        {pane && <SessionPaneView pane={pane} session={session} onOpenDiff={() => setPane("diff")} onClose={() => setPane(null)} />}
        </View>

        <View style={styles.dock}>
          {notice && (
            <T accessibilityLiveRegion="polite" style={styles.notice} onPress={() => setNotice(null)}>
              {notice}
            </T>
          )}
          {choice && (
            <CodeComposer
              draft={draft}
              onDraftChange={(text) => {
                // Otro texto es otro pedido: lleva su propia clave.
                requestKey.current = null;
                setDraft(text);
              }}
              onSubmit={() => void send()}
              canSend={canSend}
              working={active}
              onStop={() => void stop()}
              choice={choice}
              onChoiceChange={setChoice}
              catalog={catalog}
              onOpenModels={refreshCatalog}
              folder={sessionFolder(session)}
              attachments={attachments}
              onAttach={(source) => void attach(source)}
              onRemoveAttachment={(key) => setAttachments((current) => current.filter((item) => item.key !== key))}
              dictation={dictation}
              onConnector={connector}
            />
          )}
        </View>
      </KeyboardAvoidingView>
      <AppPanel open={panelOpen} onClose={() => setPanelOpen(false)} activeSessionId={sessionId} />
    </SafeAreaView>
  );
}

/** La carpeta de la sesión, por su último tramo (como el chip de la carpeta del editor). */
function sessionFolder(session: CodeSessionDetail | null): string | null {
  const workspace = session?.metadata?.source_workspace;
  if (typeof workspace !== "string" || !workspace.trim()) return null;
  return folderName(workspace);
}

const styles = StyleSheet.create({
  // Los tonos del editor del escritorio: el fondo de la charla un escalón arriba del fondo.
  screen: { flex: 1, backgroundColor: editor.chatBg },
  flex: { flex: 1 },
  // Como la fila flotante de la charla de Daimon: el botón suelto, sin barra ni borde.
  bar: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 10, paddingTop: 6, paddingBottom: 4 },
  titleBox: { flex: 1, minWidth: 0, paddingVertical: 4 },
  // Apagado: así no se pega a los botones de los paneles, que van en tinta.
  title: { fontSize: 14.5, lineHeight: 21, color: colors.inkQuiet },
  titleInput: {
    flex: 1,
    minWidth: 0,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.medium,
    fontSize: 15,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  thread: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 16, gap: 22 },
  turn: { gap: 10 },
  userTurn: { alignSelf: "flex-end", maxWidth: "86%", alignItems: "flex-end", gap: 4 },
  userBubble: {
    backgroundColor: editor.bubble,
    borderRadius: radius.card,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  bubbleText: { fontSize: 15, lineHeight: 23, color: colors.ink },
  time: { fontSize: 11, color: colors.inkFaint, paddingHorizontal: 2 },
  reply: { alignSelf: "stretch", gap: 6, paddingHorizontal: 2 },
  replyText: { fontSize: 15, lineHeight: 24, color: editor.read },
  state: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 2 },
  waiting: { color: colors.accent },
  bad: { color: colors.danger },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 6, gap: 6 },
  notice: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted, paddingHorizontal: 8 },
});
