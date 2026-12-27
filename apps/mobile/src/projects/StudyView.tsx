import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { ProjectSource, StudyKind, StudyQuizQuestion, StudyResult } from "@daimon/core";
import { IconCheck, IconFileText, IconListTree, IconQuestionMark } from "@tabler/icons-react-native";

import { T } from "../components/ui";
import { colors, ICON_STROKE, radius } from "../theme";
import { KIND_LABEL, optionVerdict, outlineRows, STUDY_KINDS } from "./study";

const KIND_ICON: Record<StudyKind, (color: string) => ReactNode> = {
  summary: (color) => <IconFileText size={18} color={color} strokeWidth={ICON_STROKE} />,
  outline: (color) => <IconListTree size={18} color={color} strokeWidth={ICON_STROKE} />,
  quiz: (color) => <IconQuestionMark size={18} color={color} strokeWidth={ICON_STROKE} />,
};

/**
 * El menú del `+` de Estudio, como el del escritorio: qué armar y de qué documento. Lo elegido
 * lleva ✓ y se lee en el texto del cuadro. Va dentro de la caja, arriba del texto.
 */
export function StudyMenu({
  kind,
  onKind,
  sources,
  sourceId,
  onSource,
}: {
  kind: StudyKind;
  onKind: (kind: StudyKind) => void;
  sources: ProjectSource[];
  sourceId: string;
  onSource: (id: string) => void;
}) {
  return (
    <ScrollView style={styles.menu} accessibilityRole="menu" keyboardShouldPersistTaps="handled">
      <T style={styles.section}>Qué armar</T>
      {STUDY_KINDS.map((value) => (
        <MenuRow key={value} label={KIND_LABEL[value]} checked={value === kind} onPress={() => onKind(value)}>
          {KIND_ICON[value](colors.inkMuted)}
        </MenuRow>
      ))}
      {sources.length > 0 && <T style={styles.section}>Documento</T>}
      {sources.map((source) => (
        <MenuRow key={source.id} label={source.original_name} checked={source.id === sourceId} onPress={() => onSource(source.id)} />
      ))}
    </ScrollView>
  );
}

function MenuRow({ label, checked, onPress, children }: { label: string; checked: boolean; onPress: () => void; children?: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ checked }}
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: colors.keycap }]}
    >
      {children}
      <T numberOfLines={1} style={styles.menuLabel}>
        {label}
      </T>
      {checked && <IconCheck size={15} color={colors.ink} strokeWidth={ICON_STROKE} />}
    </Pressable>
  );
}

/** Lo armado: el resumen con sus ideas, el esquema con su sangría o el cuestionario para contestar. */
export function StudyResultView({ result }: { result: StudyResult }) {
  return (
    <View accessibilityLabel={`${KIND_LABEL[result.kind]} de ${result.document}`} style={styles.result}>
      <T style={styles.kicker}>
        {KIND_LABEL[result.kind]} · {result.document}
        {result.truncated ? " · se leyó el principio del documento" : ""}
      </T>
      {result.kind === "summary" && (
        <>
          <T weight="medium" selectable style={styles.title}>
            {result.artifact.title}
          </T>
          <T selectable style={styles.text}>
            {result.artifact.summary}
          </T>
          {result.artifact.key_points.map((point, index) => (
            <View key={index} style={styles.point}>
              <T style={styles.bullet}>•</T>
              <T selectable style={[styles.text, { flex: 1 }]}>
                {point}
              </T>
            </View>
          ))}
        </>
      )}
      {result.kind === "outline" && (
        <>
          <T weight="medium" selectable style={styles.title}>
            {result.artifact.title}
          </T>
          {outlineRows(result.artifact.sections).map((row, index) => (
            <T key={index} selectable style={[styles.text, { paddingLeft: 12 + row.depth * 16 }, row.depth === 0 && { color: colors.ink }]}>
              {row.title}
            </T>
          ))}
        </>
      )}
      {result.kind === "quiz" &&
        result.artifact.questions.map((question, index) => <QuizQuestion key={index} number={index + 1} question={question} />)}
    </View>
  );
}

/** Una pregunta: se toca una opción y se ve si era la correcta, con el porqué. */
function QuizQuestion({ number, question }: { number: number; question: StudyQuizQuestion }) {
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <View style={styles.question}>
      <T weight="medium" selectable style={styles.questionText}>
        {number}. {question.question}
      </T>
      <View accessibilityRole="radiogroup" accessibilityLabel={`Pregunta ${number}`} style={{ gap: 4 }}>
        {question.options.map((option, index) => {
          const verdict = optionVerdict(picked, index, question.answer);
          return (
            <Pressable
              key={index}
              accessibilityRole="radio"
              accessibilityState={{
                checked: picked === index,
                disabled: picked !== null,
              }}
              disabled={picked !== null}
              onPress={() => setPicked(index)}
              style={({ pressed }) => [
                styles.option,
                pressed && { backgroundColor: colors.keycap },
                verdict === "right" && { backgroundColor: `${colors.ok}26` },
                verdict === "wrong" && {
                  backgroundColor: `${colors.danger}26`,
                },
              ]}
            >
              <T style={[styles.text, verdict === "right" && { color: colors.ok }, verdict === "wrong" && { color: colors.danger }]}>{option}</T>
            </Pressable>
          );
        })}
      </View>
      {picked !== null && question.explanation ? <T style={styles.explanation}>{question.explanation}</T> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  menu: {
    alignSelf: "stretch",
    maxHeight: 300,
    borderRadius: radius.card,
    backgroundColor: colors.raised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    padding: 5,
  },
  section: {
    fontSize: 11.5,
    color: colors.inkFaint,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 4,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: radius.key - 2,
  },
  menuLabel: { flex: 1, fontSize: 15 },
  result: { gap: 8, paddingVertical: 4 },
  kicker: {
    fontSize: 11,
    letterSpacing: 1,
    textTransform: "uppercase",
    color: colors.inkFaint,
  },
  title: { fontSize: 18, lineHeight: 25, color: colors.ink },
  text: { fontSize: 14.5, lineHeight: 22, color: colors.inkSoft },
  point: { flexDirection: "row", gap: 8, paddingLeft: 4 },
  bullet: { fontSize: 14.5, lineHeight: 22, color: colors.inkMuted },
  question: { gap: 8, paddingBottom: 10 },
  questionText: { fontSize: 14.5, lineHeight: 22, color: colors.ink },
  option: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.key,
  },
  explanation: { fontSize: 12.5, lineHeight: 19, color: colors.inkMuted },
});
