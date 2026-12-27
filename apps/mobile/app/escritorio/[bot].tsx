import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Pressable, StyleSheet, View } from "react-native";
import { KEEP_GOING } from "@daimon/core";
import { IconChevronLeft, IconPower } from "@tabler/icons-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import type { ComputerStatus } from "../../src/bots/botComputer";
import { useBots } from "../../src/bots/BotsProvider";
import { botComputerClient } from "../../src/bots/client";
import { leaveForChat } from "../../src/bots/pendingSay";
import { ComputerSetup } from "../../src/components/ComputerSetup";
import { LiveScreen } from "../../src/components/LiveScreen";
import { ScreenKeys } from "../../src/components/ScreenKeys";
import type { ScreenHandle } from "../../src/components/ScreenView";
import { KeyButton, T } from "../../src/components/ui";
import { colors, ICON_STROKE, radius } from "../../src/theme";

const POLL_MS = 5000;
/** Mientras se arma o arranca se mira más seguido. */
const STARTING_MS = 2000;

/**
 * La computadora de un bot: su escritorio en vivo, como el visor de la PC, o crearla y
 * encenderla si no está. Mientras la usa el bot, sólo se mira; «Tomar el control» deja tocar y escribir,
 * y «Ya terminé» se la devuelve, vuelve a su charla y le avisa que siga (23/12).
 */
export default function BotScreenView() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const router = useRouter();
  const bots = useBots();
  const bot = [...bots.bots, ...bots.archived].find((candidate) => candidate.id === botId) ?? null;
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const screen = useRef<ScreenHandle>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await botComputerClient.status(botId));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [botId]);

  const starting = status?.state === "creando" || status?.state === "arrancando";
  // También la pueden tomar o devolver desde la PC.
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), starting ? STARTING_MS : POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, starting]);

  const on = status?.state === "encendida";
  const mine = on && status.control === "persona";
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const act = async (action: () => Promise<unknown>) => {
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorking(false);
    }
  };
  const take = () =>
    act(async () => {
      await botComputerClient.setControl(botId, true);
      await refresh();
    });
  const done = () =>
    act(async () => {
      await botComputerClient.setControl(botId, false);
      // Si el bot la había pedido, su charla le avisa que siga.
      leaveForChat(botId, { text: KEEP_GOING, ifAsked: true });
      router.dismissTo({ pathname: "/chat/[thread]", params: { thread: botId } });
    });
  const turnOff = () => act(async () => setStatus(await botComputerClient.stop(botId)));

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.bar}>
        <KeyButton label="Volver" plain onPress={back}>
          <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
        <T weight="medium" numberOfLines={1} style={styles.title}>
          {bot?.name ?? "Su escritorio"}
          {status?.server ? ` · ${status.server}` : ""}
        </T>
        {on && !mine && (
          <KeyButton label="Apagar su computadora" plain onPress={() => void turnOff()}>
            <IconPower size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
          </KeyButton>
        )}
        {on && (
          <Pressable
            accessibilityRole="button"
            disabled={working}
            onPress={() => void (mine ? done() : take())}
            style={({ pressed }) => [styles.control, (pressed || working) && { opacity: 0.5 }]}
          >
            <T weight="bold" style={styles.controlText}>
              {mine ? "Ya terminé" : "Tomar el control"}
            </T>
          </Pressable>
        )}
      </View>
      {error && <T style={styles.error}>{error}</T>}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        {on && <LiveScreen botId={botId} mode={status.control} screen={screen} />}
        {status && !on && <ComputerSetup botId={botId} status={status} onChange={setStatus} />}
        {mine && <ScreenKeys onCommand={(command) => screen.current?.run(command)} />}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  title: { flex: 1, minWidth: 0, fontSize: 15.5, color: colors.ink },
  control: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.key, backgroundColor: colors.ink },
  controlText: { fontSize: 14, color: colors.surface },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 16, paddingVertical: 8 },
});
