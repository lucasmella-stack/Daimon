import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { IconDeviceDesktop } from "@tabler/icons-react-native";
import { KEEP_GOING } from "@daimon/core";
import { useFocusEffect, useRouter } from "expo-router";

import type { ComputerStatus } from "../bots/botComputer";
import { botComputerClient } from "../bots/client";
import { requestStage } from "../bots/computerRequest";
import { colors, ICON_STROKE, radius } from "../theme";
import { HelpButton, HelpText } from "./HelpHint";
import { LiveScreen } from "./LiveScreen";
import { T } from "./ui";
import { repeat } from "../daimon/repeat";

/** Con el cartel a la vista, cada cuánto se mira si la tomaron o la devolvieron desde la PC. */
const POLL_MS = 5000;

/** Un pedido que ya pasó: una línea, con el motivo en el «?». */
export function PastComputerRequest({ reason }: { reason: string }) {
  const [help, setHelp] = useState(false);
  return (
    <View style={styles.past}>
      <View style={styles.pastHead}>
        <T style={styles.pastText}>Pidió que tomes su computadora</T>
        <HelpButton label="Por qué la pidió" open={help} onPress={() => setHelp((open) => !open)} />
      </View>
      {help && <HelpText>{reason}</HelpText>}
    </View>
  );
}

/**
 * El bot pide que tomes su computadora: en vez de un párrafo, su pantalla en vivo con el
 * botón para tomarla. Para qué la pide está en el «?». «Ya terminé» está siempre al lado: se la devuelve,
 * si la tenías, y le avisa que siga.
 */
export function ComputerRequest({
  botId,
  name,
  reason,
  busy,
  onContinue,
}: {
  botId: string;
  name: string;
  reason: string;
  /** El bot está contestando: todavía no se le puede escribir. */
  busy: boolean;
  /** Le escribe al bot para que siga. */
  onContinue: (text: string) => void;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [help, setHelp] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // La pantalla en vivo se corta al salir de la charla: dos visores a la vez gastan de más.
  const [visible, setVisible] = useState(true);
  const taken = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const next = await botComputerClient.status(botId);
      if (next.control === "persona") taken.current = true;
      setStatus(next);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [botId]);

  useFocusEffect(
    useCallback(() => {
      setVisible(true);
      void refresh();
      const stop = repeat(refresh, POLL_MS);
      return () => {
        stop();
        setVisible(false);
      };
    }, [refresh]),
  );
  useEffect(() => {
    taken.current = false;
  }, [botId, reason]);

  const open = () => router.push({ pathname: "/escritorio/[bot]", params: { bot: botId } });
  const act = async (action: () => Promise<unknown>) => {
    setWorking(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorking(false);
    }
  };
  const take = () =>
    act(async () => {
      await botComputerClient.setControl(botId, true);
      taken.current = true;
      open();
    });
  const done = () =>
    act(async () => {
      if (status?.control === "persona") await botComputerClient.setControl(botId, false);
      onContinue(KEEP_GOING);
    });

  const stage = requestStage(status, taken.current);
  const title = stage === "yours" ? "La tenés vos" : stage === "returned" ? "Se la devolviste" : "Te pide que tomes el control";

  return (
    <View style={styles.card} accessibilityLabel={`Computadora de ${name}`}>
      <View style={styles.head}>
        <IconDeviceDesktop size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        <T weight="medium" numberOfLines={1} style={styles.title}>
          {title}
        </T>
        <HelpButton label="Para qué la pide" open={help} onPress={() => setHelp((current) => !current)} />
      </View>
      {help && (
        <View style={styles.reason}>
          <HelpText>{reason}</HelpText>
        </View>
      )}
      {stage === "off" ? (
        <T style={styles.off}>{status ? "Su computadora está apagada: encendela desde su carpeta." : (error ?? "Mirando su computadora…")}</T>
      ) : (
        <View style={styles.screen}>{visible && <LiveScreen botId={botId} mode={status!.control} still />}</View>
      )}
      {stage !== "off" && (
        <View style={styles.actions}>
          {stage === "yours" ? (
            <Action label="Volver a usarla" disabled={working} onPress={open} />
          ) : (
            <Action label="Tomar el control" main={stage === "take"} disabled={working} onPress={() => void take()} />
          )}
          <Action label="Ya terminé" main={stage !== "take"} disabled={working || busy} onPress={() => void done()} />
        </View>
      )}
      {error && stage !== "off" && <T style={styles.error}>{error}</T>}
    </View>
  );
}

function Action({ label, main = false, disabled, onPress }: { label: string; main?: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, main && styles.actionMain, (pressed || disabled) && { opacity: 0.5 }]}
    >
      <T weight="bold" style={{ fontSize: 14, color: main ? colors.surface : colors.inkMuted }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { alignSelf: "stretch", overflow: "hidden", borderRadius: radius.card, backgroundColor: colors.field },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 11 },
  title: { flex: 1, minWidth: 0, fontSize: 14.5, color: colors.ink },
  reason: { paddingHorizontal: 14, paddingBottom: 11 },
  // La proporción del escritorio del bot (1280 × 800).
  screen: { width: "100%", aspectRatio: 1.6, backgroundColor: colors.screen },
  off: { fontSize: 13, lineHeight: 19, color: colors.inkMuted, paddingHorizontal: 14, paddingBottom: 13 },
  actions: { flexDirection: "row", alignItems: "center", gap: 4, padding: 10 },
  action: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.key },
  actionMain: { backgroundColor: colors.ink },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 14, paddingBottom: 12 },
  past: { alignItems: "center", paddingHorizontal: 20 },
  pastHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  pastText: { fontSize: 11.5, color: colors.inkFaint },
});
