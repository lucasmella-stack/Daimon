import { useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  canSendReport,
  prepareReport,
  REPORT_MAX_CHARS,
  reportDetails,
  reportIssueUrl,
  sendReport,
  type Report,
  type ReportKind,
  type ReportResult,
} from "@daimon/core";
import Constants from "expo-constants";
import { IconTool } from "@tabler/icons-react-native";

import { Segmented } from "../components/controls";
import { SlidePanel } from "../components/SlidePanel";
import { KeyButton, T } from "../components/ui";
import { colors, font, ICON_STROKE, radius } from "../theme";

const KINDS: { value: ReportKind; label: string }[] = [
  { value: "falla", label: "Algo no anda" },
  { value: "idea", label: "Una idea" },
];

const SYSTEM = Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android" : "Web";

function openLink(url: string): void {
  Linking.openURL(url).catch((cause: unknown) => console.warn("Daimon: no se pudo abrir el enlace del reporte", cause));
}

/** La llavecita, al lado de la cuenta como en el escritorio: abre el reporte. */
export function ReportKey() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <KeyButton label="Contar un problema" plain onPress={() => setOpen(true)}>
        <IconTool size={20} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
      </KeyButton>
      {open && <ReportSheet onClosed={() => setOpen(false)} />}
    </>
  );
}

/**
 * Contar qué falla desde el teléfono, sin cuenta de GitHub y sin pasar por la PC: justo lo que falla puede
 * ser la conexión con ella. Se ve lo mismo que se manda, ya tapado, porque queda publicado.
 */
export function ReportSheet({ onClosed }: { onClosed: () => void }) {
  const [kind, setKind] = useState<ReportKind>("falla");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);

  const report: Report = { kind, text, app: "móvil", version: Constants.expoConfig?.version ?? "", system: SYSTEM };
  const shown = prepareReport(report);
  const hidden = shown.text !== text.trim();
  const canSend = canSendReport(text) && !sending;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setResult(await sendReport(report));
    setSending(false);
  };

  return (
    <SlidePanel title="Contanos qué pasó" onClosed={onClosed}>
      {(close) => (
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {result?.ok ? (
            <>
              <T accessibilityLiveRegion="polite" style={styles.done}>
                Llegó. Gracias: lo leemos y te queda el seguimiento en GitHub.
              </T>
              {result.url && <Action label="Verlo" onPress={() => openLink(result.url!)} />}
              <Action label="Listo" main onPress={close} />
            </>
          ) : (
            <>
              <Segmented value={kind} options={KINDS} onChange={setKind} label="Qué es" />
              <TextInput
                value={text}
                onChangeText={setText}
                multiline
                maxLength={REPORT_MAX_CHARS}
                accessibilityLabel="Qué pasó"
                placeholder={kind === "falla" ? "Qué hiciste, qué esperabas y qué pasó" : "Qué te gustaría que haga"}
                placeholderTextColor={colors.inkFaint}
                style={styles.input}
              />
              {hidden && (
                <View>
                  <T style={styles.hint}>Tapamos algo que parecía privado. Sale así:</T>
                  <T style={styles.shown}>{shown.text}</T>
                </View>
              )}
              <T style={styles.hint}>
                Queda a la vista de todos en GitHub, junto con: {reportDetails(shown)}. Tus charlas y archivos no se mandan.
              </T>
              {result && !result.ok && (
                <>
                  <T accessibilityLiveRegion="polite" style={styles.error}>
                    {result.reason}
                  </T>
                  <Action label="Abrirlo en GitHub" onPress={() => openLink(reportIssueUrl(report))} />
                </>
              )}
              <Action label={sending ? "Mandando…" : "Mandar"} main disabled={!canSend} onPress={() => void send()} />
            </>
          )}
        </ScrollView>
      )}
    </SlidePanel>
  );
}

function Action({ label, onPress, main = false, disabled = false }: { label: string; onPress: () => void; main?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, main && styles.main, disabled && { opacity: 0.35 }, pressed && { opacity: 0.7 }]}
    >
      <T weight="bold" style={{ fontSize: 14.5, color: main ? colors.surface : colors.ink }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14 },
  input: {
    minHeight: 150,
    padding: 12,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 21,
    textAlignVertical: "top",
  },
  hint: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted },
  shown: { marginTop: 4, fontSize: 13, lineHeight: 19, color: colors.inkSoft },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger },
  done: { fontSize: 15, lineHeight: 22, color: colors.inkSoft },
  action: { height: 44, alignItems: "center", justifyContent: "center", borderRadius: radius.key, backgroundColor: colors.field },
  main: { backgroundColor: colors.ink },
});
