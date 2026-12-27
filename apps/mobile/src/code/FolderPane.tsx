import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { formatBytes, type SessionFile, type SessionFileEntry } from "@daimon/core";
import { IconChevronLeft, IconFile, IconFolder, IconLink } from "@tabler/icons-react-native";

import { codeClient } from "../bots/client";
import { T } from "../components/ui";
import { colors, font, ICON_STROKE, mono, radius } from "../theme";

/**
 * La Carpeta de la sesión, como el `FolderPane` del escritorio:
 * la copia de trabajo de a un nivel; tocar una carpeta entra, tocar un archivo lo abre, y se edita y
 * se guarda ahí mismo. Guardar lleva el hash de lo leído: si el agente lo cambió mientras tanto, no se
 * pisa y se avisa.
 */
export function FolderPane({ sessionId }: { sessionId: string }) {
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<SessionFileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setEntries(null);
    setError(null);
    codeClient
      .listFiles(sessionId, dir)
      .then((list) => alive && setEntries(list))
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      alive = false;
    };
  }, [dir, sessionId]);

  if (openPath) return <FileView sessionId={sessionId} path={openPath} onBack={() => setOpenPath(null)} />;

  const crumbs = dir ? dir.split("/") : [];
  return (
    <View style={styles.flex}>
      {/* Dónde se está: cada tramo lleva a esa carpeta; el primero, a la raíz de la copia. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.crumbBar} contentContainerStyle={styles.crumbs}>
        <Pressable accessibilityRole="button" onPress={() => setDir("")} hitSlop={6}>
          <T style={[styles.crumb, crumbs.length === 0 && styles.crumbHere]}>copia</T>
        </Pressable>
        {crumbs.map((name, index) => {
          const target = crumbs.slice(0, index + 1).join("/");
          const here = index === crumbs.length - 1;
          return (
            <View key={target} style={styles.crumbRow}>
              <T style={styles.crumbSep}>/</T>
              <Pressable accessibilityRole="button" disabled={here} onPress={() => setDir(target)} hitSlop={6}>
                <T style={[styles.crumb, here && styles.crumbHere]}>{name}</T>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
      <ScrollView contentContainerStyle={styles.list}>
        {error && <T style={styles.error}>{error}</T>}
        {entries === null && !error && <T style={styles.empty}>Leyendo la carpeta…</T>}
        {entries?.length === 0 && <T style={styles.empty}>Carpeta vacía.</T>}
        {entries?.map((entry) => {
          const link = entry.type === "link";
          return (
            <Pressable
              key={entry.path}
              accessibilityRole="button"
              accessibilityLabel={link ? `${entry.name}, enlace: no se abre` : entry.name}
              disabled={link}
              onPress={() => (entry.type === "dir" ? setDir(entry.path) : setOpenPath(entry.path))}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.edge }, link && { opacity: 0.5 }]}
            >
              {entry.type === "dir" ? (
                <IconFolder size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              ) : link ? (
                <IconLink size={17} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
              ) : (
                <IconFile size={17} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
              )}
              <T numberOfLines={1} style={styles.name}>
                {entry.name}
              </T>
              {entry.type === "file" && <T style={styles.size}>{formatBytes(entry.size)}</T>}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Un archivo abierto: se lee, se edita y se guarda sin pisar lo que haya cambiado mientras tanto. */
function FileView({ sessionId, path, onBack }: { sessionId: string; path: string; onBack: () => void }) {
  const [file, setFile] = useState<SessionFile | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const read = await codeClient.readFile(sessionId, path);
      setFile(read);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [path, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!file || draft === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await codeClient.writeFile(sessionId, path, draft, file.sha256);
      setFile({ ...file, content: draft, sha256: result.sha256 });
      setDraft(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const editing = draft !== null;
  const changed = editing && draft !== file?.content;
  const name = path.split("/").pop() ?? path;

  return (
    <View style={styles.flex}>
      <View style={styles.fileBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Volver a la carpeta" onPress={onBack} hitSlop={8} style={styles.back}>
          <IconChevronLeft size={18} color={colors.ink} strokeWidth={ICON_STROKE} />
        </Pressable>
        <T numberOfLines={1} weight="medium" style={styles.fileName}>
          {name}
        </T>
        {file && !editing && (
          <Pressable accessibilityRole="button" onPress={() => setDraft(file.content)} style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}>
            <T style={styles.actionText}>Editar</T>
          </Pressable>
        )}
        {editing && (
          <>
            <Pressable accessibilityRole="button" onPress={() => setDraft(null)} style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}>
              <T style={styles.actionText}>Cancelar</T>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !changed || saving }}
              disabled={!changed || saving}
              onPress={() => void save()}
              style={[styles.action, styles.primary, (!changed || saving) && { opacity: 0.4 }]}
            >
              <T weight="bold" style={[styles.actionText, { color: colors.surface }]}>
                {saving ? "Guardando…" : "Guardar"}
              </T>
            </Pressable>
          </>
        )}
        {saved && <T style={styles.savedText}>Guardado</T>}
      </View>
      {error && (
        <T style={styles.error} onPress={() => void load()}>
          {error} Tocá para volver a abrirlo.
        </T>
      )}
      {file === null && !error ? (
        <T style={styles.empty}>Abriendo…</T>
      ) : editing ? (
        <TextInput
          value={draft ?? ""}
          onChangeText={setDraft}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          accessibilityLabel={`Contenido de ${name}`}
          style={styles.editor}
          textAlignVertical="top"
        />
      ) : (
        <ScrollView style={styles.flex}>
          <ScrollView horizontal contentContainerStyle={styles.code}>
            <T selectable style={styles.codeText}>
              {file?.content ?? ""}
            </T>
          </ScrollView>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Sin `flexGrow: 0` un ScrollView horizontal se estira a lo alto y se comía media pantalla.
  crumbBar: { flexGrow: 0, flexShrink: 0 },
  crumbs: { alignItems: "center", paddingHorizontal: 16, paddingVertical: 10, gap: 2 },
  crumbRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  crumb: { fontSize: 12.5, color: colors.inkMuted },
  crumbHere: { color: colors.ink },
  crumbSep: { fontSize: 12.5, color: colors.inkFaint, paddingHorizontal: 2 },
  list: { paddingHorizontal: 8, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.key - 3 },
  name: { flex: 1, minWidth: 0, fontSize: 13.5, color: colors.inkSoft },
  size: { fontSize: 11.5, color: colors.inkFaint },
  empty: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 16, paddingVertical: 12 },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 16, paddingVertical: 8 },
  fileBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  back: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: radius.key - 3 },
  fileName: { flex: 1, minWidth: 0, fontSize: 13.5, color: colors.ink },
  action: { height: 30, paddingHorizontal: 10, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: colors.ink },
  actionText: { fontSize: 13, color: colors.inkSoft },
  savedText: { fontSize: 12, color: colors.ok },
  code: { padding: 14 },
  codeText: { fontFamily: mono.regular, fontSize: 12.5, lineHeight: 19, color: colors.inkSoft },
  editor: {
    flex: 1,
    padding: 14,
    fontFamily: mono.regular,
    fontSize: 12.5,
    lineHeight: 19,
    color: colors.ink,
    backgroundColor: colors.field,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
});
