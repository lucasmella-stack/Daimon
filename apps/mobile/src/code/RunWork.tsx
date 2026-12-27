import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { runStepsSummary, type CodeRunWork, type RunStep } from "@daimon/core";
import {
  IconChevronDown,
  IconChevronRight,
  IconFileText,
  IconFolder,
  IconPencil,
  IconSearch,
  IconTerminal2,
  IconTool,
  IconX,
} from "@tabler/icons-react-native";

import { codeClient } from "../bots/client";
import { eyeColorOf, ThinkingEyes } from "../components/ThinkingIndicator";
import { T } from "../components/ui";
import { useEyeStyle } from "../settings/eyeStyleStore";
import { colors, editor, ICON_STROKE, mono, radius } from "../theme";

/** Con más pasos que estos, se ven los últimos y los anteriores se piden (como el escritorio). */
const VISIBLE = 6;

const ICONS: Record<string, typeof IconTool> = {
  run_command: IconTerminal2,
  file_read: IconFileText,
  file_edit: IconPencil,
  file_write: IconPencil,
  list_dir: IconFolder,
  grep_search: IconSearch,
};

/** Lo que hace ahora, con los ojitos que se mueven: la misma línea que el hilo del escritorio. */
export function LiveWork({ text }: { text: string }) {
  const eyes = useEyeStyle();
  return (
    <View accessibilityLiveRegion="polite" style={styles.live}>
      <ThinkingEyes color={eyeColorOf(eyes)} />
      <T numberOfLines={2} style={styles.liveText}>
        {text}
      </T>
    </View>
  );
}

/** Lo que fue haciendo cada tarea: abierto mientras trabaja, plegado cuando terminó. */
export function RunWork({ work }: { work: CodeRunWork }) {
  return work.tasks.map((task) => <TaskSteps key={task.id} {...task} taskId={task.id} />);
}

function TaskSteps({ taskId, title, running, steps }: { taskId: string; title: string; running: boolean; steps: RunStep[] }) {
  // Lo que se abrió o cerró a mano gana sobre el estado de la tarea.
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  // En la sesión viaja sólo el renglón de cada paso; lo que salió se pide al abrir uno.
  const [full, setFull] = useState<RunStep[]>([]);
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);
  const open = toggled ?? running;
  const hidden = showAll ? 0 : Math.max(0, steps.length - VISIBLE);
  const Chevron = open ? IconChevronDown : IconChevronRight;

  const toggleStep = (index: number) => {
    if (expanded === index) {
      setExpanded(null);
      return;
    }
    setExpanded(index);
    if (!steps[index]?.more || full[index] || loading.current) return;
    loading.current = true;
    setFailed(false);
    codeClient
      .fetchTaskSteps(taskId)
      .then(setFull)
      .catch((cause: unknown) => {
        console.warn("Daimon: no se pudieron traer los pasos:", cause);
        setFailed(true);
      })
      .finally(() => {
        loading.current = false;
      });
  };

  return (
    <View style={styles.task}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={8}
        onPress={() => setToggled(!open)}
        style={styles.summary}
      >
        <Chevron size={13} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        <T numberOfLines={1} style={styles.muted}>
          {title ? `${title} · ${runStepsSummary(steps)}` : runStepsSummary(steps)}
        </T>
      </Pressable>
      {open && (
        <View style={styles.list}>
          {hidden > 0 && (
            <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setShowAll(true)} style={styles.row}>
              <T style={styles.muted}>Ver los {hidden} anteriores</T>
            </Pressable>
          )}
          {steps.slice(hidden).map((step, offset) => {
            const index = hidden + offset;
            return (
              <StepRow
                key={index}
                step={full[index] ?? step}
                open={expanded === index}
                failed={failed}
                onToggle={() => toggleStep(index)}
              />
            );
          })}
        </View>
      )}
    </View>
  );
}

function StepRow({ step, open, failed, onToggle }: { step: RunStep; open: boolean; failed: boolean; onToggle: () => void }) {
  const command = step.tool === "run_command";
  const hasBody = Boolean(step.output || step.old || step.new);
  const canOpen = hasBody || step.more === true;
  const Icon = step.ok ? (ICONS[step.tool] ?? IconTool) : IconX;
  const Chevron = open ? IconChevronDown : IconChevronRight;
  return (
    <View>
      <Pressable
        accessibilityRole={canOpen ? "button" : undefined}
        accessibilityState={canOpen ? { expanded: open } : undefined}
        disabled={!canOpen}
        onPress={onToggle}
        style={styles.row}
      >
        <Icon size={14} color={step.ok ? colors.inkMuted : colors.danger} strokeWidth={ICON_STROKE} />
        <T numberOfLines={1} style={[styles.stepText, command && styles.command, open && { color: colors.ink }]}>
          {command && step.detail ? step.detail : step.text}
        </T>
        {!step.ok && <T style={styles.bad}>{command ? "terminó con error" : "no salió"}</T>}
        {canOpen && <Chevron size={13} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}
      </Pressable>
      {open && !hasBody && canOpen && (
        <T style={styles.muted}>{failed ? "No se pudo traer lo que salió. Cerralo y abrilo para reintentar." : "Trayendo lo que salió…"}</T>
      )}
      {open && hasBody && (
        <ScrollView style={styles.body} nestedScrollEnabled>
          {step.old || step.new ? (
            <>
              {step.old && <T selectable style={[styles.code, { color: colors.danger }]}>{prefixed("- ", step.old)}</T>}
              {step.new && <T selectable style={[styles.code, { color: colors.ok }]}>{prefixed("+ ", step.new)}</T>}
            </>
          ) : (
            <T selectable style={styles.code}>
              {step.output}
            </T>
          )}
        </ScrollView>
      )}
    </View>
  );
}

function prefixed(prefix: string, value: string): string {
  return value
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

const styles = StyleSheet.create({
  live: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  liveText: { flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.inkMuted },
  task: { gap: 2, paddingHorizontal: 2 },
  summary: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", maxWidth: "100%", minHeight: 30 },
  muted: { flexShrink: 1, fontSize: 13, lineHeight: 19, color: colors.inkMuted },
  // Una línea a la izquierda, sin recuadro: los pasos son el camino, no la respuesta.
  list: { borderLeftWidth: 1, borderLeftColor: colors.divider, marginLeft: 6, paddingLeft: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  stepText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.inkMuted },
  command: { fontFamily: mono.regular, fontSize: 12 },
  bad: { fontSize: 12, color: colors.danger },
  body: { maxHeight: 260, borderRadius: radius.key, backgroundColor: editor.bubble, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 8 },
  code: { fontFamily: mono.regular, fontSize: 12, lineHeight: 19, color: editor.read },
});
