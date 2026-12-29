import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Pressable, StyleSheet, View } from "react-native";
import { CONNECTORS, sessionsByRepo, type CodeChoice, type CodeModelCatalog, type ConnectorId } from "@daimon/core";
import { IconMenu2 } from "@tabler/icons-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { codeClient, fetchModelOfPc } from "../../src/bots/client";
import { useDictation } from "../../src/bots/useDictation";
import { PaneToggles } from "../../src/code/SessionPanes";
import { attachmentErrorText, pickAttachment, type AttachmentSource } from "../../src/code/pickAttachment";
import { AppPanel } from "../../src/components/AppPanel";
import { CodeComposer, type CodeAttachmentChip } from "../../src/components/CodeComposer";
import { KeyButton, T } from "../../src/components/ui";
import { colors, editor, ICON_STROKE, radius } from "../../src/theme";

/** Arranca con el modo que pregunta antes de cambiar. El modelo es el de la PC apenas se sabe: lo demás se elige a la vista. */
const FIRST_CHOICE: CodeChoice = { mode: "manual", model: { modelRef: "local" } };

/**
 * Una sesión de Código nueva desde el teléfono (tanda 5e): el «Crear»
 * de la pestaña Editor o el `+` de un repo. Sólo en un repo que ya se usó desde la PC (el host lo
 * controla); la carpeta se elige entre ésos, como el chip de carpeta del editor. Al mandar, la sesión
 * se crea y se abre en su lugar.
 */
export default function NewCodeSessionScreen() {
  const { repo } = useLocalSearchParams<{ repo?: string }>();
  const router = useRouter();
  const [folders, setFolders] = useState<{ workspace: string; name: string }[] | null>(null);
  const [workspace, setWorkspace] = useState<string | null>(typeof repo === "string" && repo ? repo : null);
  const [draft, setDraft] = useState("");
  const [choice, setChoice] = useState<CodeChoice>(FIRST_CHOICE);
  const modelChosen = useRef(false);
  const [catalog, setCatalog] = useState<CodeModelCatalog | null>(null);
  const [attachments, setAttachments] = useState<CodeAttachmentChip[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  // Una por pedido escrito: si se reintenta el mismo, el host no arma otra sesión.
  const requestKey = useRef<string | null>(null);

  const [reposFailed, setReposFailed] = useState(false);
  const alive = useRef(true);
  const loadRepos = useCallback(() => {
    setReposFailed(false);
    codeClient
      .fetchSessions()
      .then((sessions) => {
        if (!alive.current) return;
        const repos = sessionsByRepo(sessions).filter((item) => item.workspace);
        setFolders(repos.map((item) => ({ workspace: item.workspace, name: item.name })));
        // Sin repo pedido, el último que se usó.
        setWorkspace((current) => current ?? repos[0]?.workspace ?? null);
      })
      .catch((cause: unknown) => {
        if (!alive.current) return;
        setReposFailed(true);
        setNotice(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);
  useEffect(() => {
    alive.current = true;
    loadRepos();
    return () => {
      alive.current = false;
    };
  }, [loadRepos]);

  const refreshCatalog = useCallback(() => {
    codeClient
      .fetchModels()
      .then(async (found) => {
        setCatalog(found);
        if (modelChosen.current) return;
        const modelRef = await fetchModelOfPc(found);
        if (!modelChosen.current) setChoice((current) => ({ ...current, model: { modelRef } }));
      })
      .catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : String(cause)));
  }, []);
  useEffect(() => refreshCatalog(), [refreshCatalog]);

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

  const connector = (id: ConnectorId) => {
    const found = CONNECTORS.find((item) => item.id === id);
    setNotice(`${found?.label ?? id} se conecta en Daimon, en la PC: Cerebro → Conexiones.`);
  };

  const uploading = attachments.some((item) => item.id === null);
  const canSend = draft.trim().length > 0 && Boolean(workspace) && !sending && !uploading;

  const send = async () => {
    if (!canSend || !workspace) return;
    setSending(true);
    setNotice(null);
    try {
      requestKey.current ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const ids = attachments.flatMap((item) => (item.id ? [item.id] : []));
      const created = await codeClient.startSession(workspace, draft.trim(), requestKey.current, { ...choice, attachmentIds: ids });
      router.replace({ pathname: "/codigo/[session]", params: { session: created.id } });
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  const folderName = folders?.find((item) => item.workspace === workspace)?.name ?? null;

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.bar}>
          {/* La misma barra que una sesión: el menú, el título y los botones de los paneles. */}
          <KeyButton label="Abrir el panel" plain onPress={() => setPanelOpen(true)}>
            <IconMenu2 size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          <T numberOfLines={1} style={styles.title} accessibilityRole="header">
            Nueva sesión
          </T>
          {/* Sin sesión todavía no hay copia que mostrar: los paneles se abren cuando arranca. */}
          <PaneToggles open={null} onToggle={() => setNotice("Los paneles se abren cuando arranca la sesión: escribí qué hacemos y mandalo.")} />
        </View>

        <View style={styles.empty}>
          {folders !== null && folders.length === 0 ? (
            <T style={styles.emptyText}>
              Todavía no hay repos con sesiones de Código. La primera se arma en Daimon, en la PC; después se
              pueden crear desde acá.
            </T>
          ) : reposFailed && !folderName ? (
            <>
              <T style={styles.emptyText}>No pude leer los repos de la PC.</T>
              <Pressable accessibilityRole="button" onPress={loadRepos} style={styles.retry}>
                <T style={{ fontSize: 14 }}>Reintentar</T>
              </Pressable>
            </>
          ) : (
            <T style={styles.emptyText}>{folderName ? `¿Qué hacemos en ${folderName}?` : "Leyendo los repos…"}</T>
          )}
        </View>

        <View style={styles.dock}>
          {notice && (
            <T accessibilityLiveRegion="polite" style={styles.notice} onPress={() => setNotice(null)}>
              {notice}
            </T>
          )}
          <CodeComposer
            draft={draft}
            onDraftChange={(text) => {
              requestKey.current = null;
              setDraft(text);
            }}
            onSubmit={() => void send()}
            canSend={canSend}
            working={false}
            onStop={() => undefined}
            choice={choice}
            onChoiceChange={(next) => {
              if (next.model !== choice.model) modelChosen.current = true;
              setChoice(next);
            }}
            catalog={catalog}
            onOpenModels={refreshCatalog}
            folder={folderName}
            folders={folders ?? undefined}
            onFolderChange={setWorkspace}
            attachments={attachments}
            onAttach={(source) => void attach(source)}
            onRemoveAttachment={(key) => setAttachments((current) => current.filter((item) => item.key !== key))}
            dictation={dictation}
            onConnector={connector}
          />
        </View>
      </KeyboardAvoidingView>
      <AppPanel open={panelOpen} onClose={() => setPanelOpen(false)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: editor.chatBg },
  flex: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 10, paddingTop: 6, paddingBottom: 4 },
  title: { flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 21, color: colors.inkQuiet },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  emptyText: { fontSize: 15, lineHeight: 23, color: colors.inkMuted, textAlign: "center" },
  retry: { marginTop: 12, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.key, backgroundColor: colors.raised },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 6, gap: 6 },
  notice: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted, paddingHorizontal: 8 },
});
