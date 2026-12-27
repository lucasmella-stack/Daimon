import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import type { SessionGit } from "@daimon/core";
import { IconArrowDown, IconArrowUp, IconGitBranch, IconGitCommit, IconRefresh } from "@tabler/icons-react-native";

import { codeClient } from "../bots/client";
import { T } from "../components/ui";
import { colors, font, ICON_STROKE, radius } from "../theme";

/** El color de cada letra de la lista de cambios, como el escritorio. */
const STATUS_COLORS: Record<string, string> = { M: "#fbbf24", A: colors.ok, "?": colors.ok, D: colors.danger, R: colors.accent };

/**
 * El panel Git de la sesión, como el `ScmView` del escritorio:
 * Repositorios (la rama y sincronizar: traer sin merge y subir), Cambios (mensaje, Commit y la lista
 * con su letra) e Historial. Todo en la copia de la sesión; cambiar de rama queda en la PC.
 */
export function GitPane({ sessionId }: { sessionId: string }) {
  const [git, setGit] = useState<SessionGit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"commit" | "sync" | null>(null);

  const load = useCallback(async () => {
    try {
      setGit(await codeClient.fetchGit(sessionId));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (which: "commit" | "sync") => {
    if (busy) return;
    setBusy(which);
    setError(null);
    try {
      if (which === "commit") {
        setGit(await codeClient.commitGit(sessionId, message));
        setMessage("");
      } else {
        setGit(await codeClient.syncGit(sessionId));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const canCommit = Boolean(git && git.changes.length > 0 && message.trim() && !busy);

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <T style={styles.label}>REPOSITORIOS</T>
      <View style={styles.repoRow}>
        <IconGitBranch size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        <T numberOfLines={1} style={styles.branch}>
          {git?.branch ?? "…"}
        </T>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sincronizar: traer y subir"
          accessibilityState={{ disabled: Boolean(busy) || !git }}
          disabled={Boolean(busy) || !git}
          onPress={() => void run("sync")}
          hitSlop={6}
          style={({ pressed }) => [styles.sync, pressed && { backgroundColor: colors.edge }, (busy || !git) && { opacity: 0.5 }]}
        >
          {busy === "sync" ? (
            <ActivityIndicator size="small" color={colors.inkMuted} />
          ) : (
            <IconRefresh size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
          )}
          {git?.upstream ? (
            <>
              <T style={styles.count}>{git.upstream.behind}</T>
              <IconArrowDown size={11} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
              <T style={styles.count}>{git.upstream.ahead}</T>
              <IconArrowUp size={11} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
            </>
          ) : (
            <T style={styles.count}>Publicar</T>
          )}
        </Pressable>
      </View>

      {error && (
        <T style={styles.error} onPress={() => void load()}>
          {error}
        </T>
      )}

      <T style={styles.label}>CAMBIOS</T>
      <View style={styles.commitRow}>
        <TextInput
          value={message}
          onChangeText={setMessage}
          placeholder="Mensaje del commit"
          placeholderTextColor={colors.inkFaint}
          accessibilityLabel="Mensaje del commit"
          multiline
          maxLength={2000}
          style={styles.message}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canCommit }}
          disabled={!canCommit}
          onPress={() => void run("commit")}
          style={[styles.commit, !canCommit && { opacity: 0.4 }]}
        >
          {busy === "commit" ? (
            <ActivityIndicator size="small" color={colors.surface} />
          ) : (
            <T weight="bold" style={styles.commitText}>
              Commit
            </T>
          )}
        </Pressable>
      </View>
      {git === null && !error && <T style={styles.empty}>Leyendo git…</T>}
      {git?.changes.length === 0 && <T style={styles.empty}>Sin cambios.</T>}
      {git?.changes.map((change) => (
        <View key={change.path} style={styles.change}>
          <T numberOfLines={1} style={styles.changePath}>
            {change.path}
          </T>
          <T weight="bold" style={[styles.letter, { color: STATUS_COLORS[change.status] ?? colors.inkMuted }]}>
            {change.status === "?" ? "U" : change.status}
          </T>
        </View>
      ))}

      <T style={styles.label}>HISTORIAL</T>
      {git?.log.length === 0 && <T style={styles.empty}>Sin commits todavía.</T>}
      {git?.log.map((item) => (
        <View key={item.hash} style={styles.commitItem}>
          <IconGitCommit size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
          <View style={styles.commitInfo}>
            <T numberOfLines={2} style={styles.subject}>
              {item.subject}
            </T>
            <T numberOfLines={1} style={styles.meta}>
              {item.short} · {item.author} · {new Date(item.date).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" })}
            </T>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 24 },
  // Los títulos de sección del escritorio: chiquitos, en mayúsculas y espaciados.
  label: { fontSize: 10.5, letterSpacing: 0.8, color: colors.inkFaint, paddingTop: 14, paddingBottom: 8 },
  repoRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  branch: { flex: 1, minWidth: 0, fontSize: 13.5, color: colors.inkSoft },
  sync: { flexDirection: "row", alignItems: "center", gap: 3, height: 30, paddingHorizontal: 8, borderRadius: radius.key - 3 },
  count: { fontSize: 12, color: colors.inkMuted },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingTop: 10 },
  commitRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  message: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 13.5,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  commit: { height: 40, paddingHorizontal: 14, borderRadius: radius.key, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink },
  commitText: { fontSize: 13.5, color: colors.surface },
  empty: { fontSize: 13, color: colors.inkFaint, paddingVertical: 8 },
  change: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  changePath: { flex: 1, minWidth: 0, fontSize: 13, color: colors.inkSoft },
  letter: { width: 16, textAlign: "center", fontSize: 12.5 },
  commitItem: { flexDirection: "row", gap: 10, paddingVertical: 8 },
  commitInfo: { flex: 1, minWidth: 0, gap: 2 },
  subject: { fontSize: 13, lineHeight: 18, color: colors.inkSoft },
  meta: { fontSize: 11.5, color: colors.inkFaint },
});
