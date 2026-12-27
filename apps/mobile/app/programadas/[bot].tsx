import { useEffect, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { IconCheck, IconPlus, IconX } from "@tabler/icons-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { useBots } from "../../src/bots/BotsProvider";
import { leaveForChat } from "../../src/bots/pendingSay";
import { BotJobs } from "../../src/components/BotJobs";
import { BotPage, rowStyle } from "../../src/components/BotPage";
import { KeyButton, T } from "../../src/components/ui";
import { colors, font, ICON_STROKE, radius } from "../../src/theme";

/**
 * Lo que un bot hace solo, a su hora: escribir una nueva, pausarlas o quitarlas, y cuántas puede correr
 * por día. Programar es pedírselo al bot: lo escrito va a su charla y se vuelve ahí a ver qué contesta.
 */
export default function BotScheduled() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const router = useRouter();
  const bots = useBots();
  const bot = bots.bots.find((candidate) => candidate.id === botId) ?? null;
  const saved = bot ? String(bot.daily_wakeups ?? 48) : "";
  /** Lo que se está escribiendo; `null` con la caja cerrada. */
  const [draft, setDraft] = useState<string | null>(null);
  const [cap, setCap] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setCap(saved), [saved]);

  const schedule = () => {
    const text = draft?.trim();
    if (!text) return;
    leaveForChat(botId, { text: `Programá esto: ${text}` });
    router.dismissTo({ pathname: "/chat/[thread]", params: { thread: botId } });
  };

  const saveCap = async () => {
    if (!bot || cap === saved) return;
    const value = Number(cap);
    if (!Number.isInteger(value) || value < 1 || value > 1440) {
      setError("Va de 1 a 1440 por día.");
      return;
    }
    setError(await bots.updateBot(bot.id, { daily_wakeups: value }));
  };

  return (
    <BotPage
      title="Programadas"
      help="Lo que hace solo, a su hora. Con el «+» le escribís una nueva como se la dirías: «los lunes a las 9, revisá las invitaciones»."
      action={
        bot && (
          <View style={styles.actions}>
            {draft?.trim() ? (
              <KeyButton label="Programar" plain onPress={schedule}>
                <IconCheck size={22} color={colors.ink} strokeWidth={2.5} />
              </KeyButton>
            ) : null}
            <KeyButton
              label={draft === null ? "Programar una nueva" : "Cancelar"}
              plain
              onPress={() => setDraft(draft === null ? "" : null)}
            >
              {draft === null ? (
                <IconPlus size={21} color={colors.ink} strokeWidth={ICON_STROKE} />
              ) : (
                <IconX size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
              )}
            </KeyButton>
          </View>
        )
      }
    >
      <BotJobs botId={botId} draft={bot ? draft : null} onDraft={setDraft} />
      {bot && (
        <View style={[rowStyle, styles.cap]}>
          <T style={styles.capText}>Tope por día</T>
          <TextInput
            value={cap}
            onChangeText={(text) => {
              setError(null);
              setCap(text.replace(/[^0-9]/g, ""));
            }}
            onBlur={() => void saveCap()}
            onSubmitEditing={() => void saveCap()}
            keyboardType="number-pad"
            maxLength={4}
            accessibilityLabel="Tope de programadas por día"
            style={styles.input}
          />
        </View>
      )}
      {error && (
        <T accessibilityRole="alert" style={styles.error}>
          {error}
        </T>
      )}
    </BotPage>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", alignItems: "center" },
  cap: { marginTop: 18 },
  capText: { flex: 1, fontSize: 15, color: colors.ink },
  input: {
    width: 76,
    minHeight: 40,
    textAlign: "center",
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, paddingVertical: 10 },
});
