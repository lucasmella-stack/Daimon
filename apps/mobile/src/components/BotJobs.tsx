import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import type { BotJob } from "@daimon/core";
import { IconAlarm, IconPlayerPause, IconPlayerPlay, IconSparkles, IconTrash } from "@tabler/icons-react-native";

import { botsClient } from "../bots/client";
import { colors, font, ICON_STROKE, radius } from "../theme";
import { T } from "./ui";

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** `hoy, 10:30`, `mañana, 07:05` o `lun 19/10, 09:00`, en la hora del teléfono. */
export function nextLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "sin próxima";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((day(at) - day(now)) / 86_400_000);
  if (diff === 0) return `hoy, ${clock}`;
  if (diff === 1) return `mañana, ${clock}`;
  return `${WEEKDAYS[at.getDay()]} ${pad(at.getDate())}/${pad(at.getMonth() + 1)}, ${clock}`;
}

/**
 * Lo que un bot tiene programado (pieza 4): cada una con su próxima
 * hora, para pausarla o quitarla al toque. El «+» de la barra
 * escribe una nueva: se le pide al bot en su charla, que entiende el horario
 * dicho en palabras y la programa.
 */
export function BotJobs({
  botId,
  draft,
  onDraft,
}: {
  botId: string;
  /** Lo que se está escribiendo; `null` con la caja cerrada (la abre el «+» de la barra, y el tilde la acepta). */
  draft: string | null;
  onDraft: (text: string) => void;
}) {
  const [jobs, setJobs] = useState<BotJob[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setJobs(await botsClient.fetchJobs(botId));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [botId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
    await load();
  };

  return (
    <View>
      {draft !== null && (
        <View style={styles.form}>
          <TextInput
            autoFocus
            multiline
            maxLength={1000}
            value={draft}
            onChangeText={onDraft}
            accessibilityLabel="Qué programar"
            placeholder="Los lunes a las 9, revisá las invitaciones"
            placeholderTextColor={colors.inkFaint}
            style={styles.input}
          />
        </View>
      )}
      {jobs === null ? null : jobs.length === 0 ? (
        draft === null && <T style={styles.hint}>Nada programado.</T>
      ) : (
        <View>
          {jobs.map((job) => {
            const paused = job.status === "paused";
            const Kind = job.kind === "reminder" ? IconAlarm : IconSparkles;
            return (
              <View key={job.id} style={[styles.row, paused && { opacity: 0.55 }]}>
                <Kind size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                <View style={styles.rowText}>
                  <T numberOfLines={2} style={styles.text}>
                    {job.text}
                  </T>
                  <T style={styles.meta}>
                    {job.kind === "reminder" ? "Recordatorio" : "Tarea"} · {job.repeat}
                    {paused ? " · en pausa" : ` · ${job.next_label || nextLabel(job.next_run_at)}`}
                  </T>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={paused ? "Reanudar" : "Pausar"}
                  hitSlop={6}
                  onPress={() => void act(() => botsClient.setJobPaused(botId, job.id, !paused))}
                  style={({ pressed }) => [styles.key, pressed && { opacity: 0.6 }]}
                >
                  {paused ? (
                    <IconPlayerPlay size={16} color={colors.ink} strokeWidth={ICON_STROKE} />
                  ) : (
                    <IconPlayerPause size={16} color={colors.ink} strokeWidth={ICON_STROKE} />
                  )}
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Quitar"
                  hitSlop={6}
                  onPress={() => void act(() => botsClient.removeJob(botId, job.id))}
                  style={({ pressed }) => [styles.key, pressed && { opacity: 0.6 }]}
                >
                  <IconTrash size={16} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
      {problem && <T style={[styles.hint, { color: colors.danger }]}>{problem}</T>}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { paddingBottom: 14 },
  input: {
    minHeight: 72,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 21,
    textAlignVertical: "top",
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  hint: { fontSize: 13, lineHeight: 19, color: colors.inkMuted },
  // Filas separadas por una línea, sin tarjeta: como los bots archivados de Ajustes.
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  text: { fontSize: 14.5, color: colors.inkSoft },
  meta: { fontSize: 12, color: colors.inkFaint },
  key: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
});
