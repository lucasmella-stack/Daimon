import { useCallback, useEffect, useState } from "react";
import { FlatList, Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { botTimeAgo, JOB_STATUS_LABELS, type RagProject } from "@daimon/core";
import { IconChevronLeft, IconFolder, IconPlus } from "@tabler/icons-react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { projectsClient } from "../../src/bots/client";

import { Retry } from "../../src/components/Retry";
import { KeyButton, T } from "../../src/components/ui";
import { colors, font, ICON_STROKE, radius } from "../../src/theme";

/**
 * Los proyectos documentales desde el teléfono: la lista y
 * uno nuevo. Adentro de cada uno se suben archivos y se pregunta.
 */
export default function ProjectsScreen() {
  const router = useRouter();
  const [projects, setProjects] = useState<RagProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setProjects((await projectsClient.listProjects()).projects);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    const title = name.trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      const project = await projectsClient.createProject(title, "");
      setName("");
      setCreating(false);
      router.push({ pathname: "/proyectos/[project]", params: { project: project.id } });
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.bar}>
        <KeyButton label="Volver" plain onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}>
          <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
        <T weight="medium" style={styles.title} accessibilityRole="header">
          Proyectos
        </T>
        <KeyButton label="Proyecto nuevo" plain onPress={() => setCreating((open) => !open)}>
          <IconPlus size={21} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
      </View>

      {creating && (
        <View style={styles.create}>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Nombre del proyecto"
            placeholderTextColor={colors.inkFaint}
            accessibilityLabel="Nombre del proyecto"
            autoFocus
            onSubmitEditing={() => void create()}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !name.trim() || saving }}
            disabled={!name.trim() || saving}
            onPress={() => void create()}
            style={[styles.primary, (!name.trim() || saving) && { opacity: 0.4 }]}
          >
            <T weight="bold" style={{ color: colors.surface, fontSize: 14 }}>
              Crear
            </T>
          </Pressable>
        </View>
      )}

      {error && <T style={styles.error}>{error}</T>}
      {error && projects === null && <Retry onPress={() => void load()} style={{ marginLeft: 20 }} />}
      <FlatList
        data={projects ?? []}
        keyExtractor={(project) => project.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          error && projects === null ? undefined : (
            <T style={styles.empty}>
              {projects === null ? "Leyendo los proyectos…" : "Todavía no hay proyectos. Creá uno con el + y subile documentos."}
            </T>
          )
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: "/proyectos/[project]", params: { project: item.id } })}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.keycap }]}
          >
            <IconFolder size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
            <View style={styles.rowText}>
              <T numberOfLines={1} style={{ fontSize: 15 }}>
                {item.name}
              </T>
              <T numberOfLines={1} style={styles.meta}>
                {[
                  `${item.source_count ?? 0} ${item.source_count === 1 ? "documento" : "documentos"}`,
                  item.latest_job_status ? JOB_STATUS_LABELS[item.latest_job_status] ?? item.latest_job_status : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </T>
            </View>
            <T style={styles.meta}>{botTimeAgo(item.updated_at)}</T>
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 6 },
  title: { flex: 1, fontSize: 16 },
  create: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  input: {
    flex: 1,
    height: 42,
    paddingHorizontal: 12,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  primary: { height: 42, paddingHorizontal: 16, borderRadius: radius.key, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink },
  list: { paddingHorizontal: 8, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: radius.key },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  meta: { fontSize: 12, color: colors.inkFaint },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, paddingHorizontal: 20, paddingBottom: 8 },
  empty: { fontSize: 13.5, lineHeight: 21, color: colors.inkMuted, padding: 12 },
});
