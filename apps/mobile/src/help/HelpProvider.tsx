import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { HELP_NO_ANSWER, helpQuestion, helpSystemPrompt, type HelpTarget } from "@daimon/core";
import { IconHelp, IconX } from "@tabler/icons-react-native";
import { usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { askPhoneHelp } from "../bots/client";
import { T } from "../components/ui";
import { colors, ICON_STROKE, radius } from "../theme";
import { HelpCtx } from "./helpContext";
import { PHONE_APP_MAP } from "./phoneAppMap";


/** En qué parte de la app se está, para la pregunta (como `section` en el escritorio). */
function sectionOf(pathname: string): string {
  if (pathname.startsWith("/cerebro/")) return `Cerebro → ${pathname.slice("/cerebro/".length)}`;
  if (pathname.startsWith("/codigo")) return "Código";
  if (pathname.startsWith("/proyectos")) return "Proyectos";
  if (pathname.startsWith("/chat/")) return "la charla con un bot";
  return "la charla con Daimon";
}

const SYSTEM = helpSystemPrompt(PHONE_APP_MAP);

/**
 * La Ayuda del teléfono: la del escritorio con el dedo. Se
 * prende desde el menú del Cerebro; prendida, mantener apretado un botón o una sección abre la
 * burbuja que lo explica, con el mismo motor que la PC. La barra de abajo dice que está prendida.
 */
export function HelpProvider({ children }: { children: ReactNode }) {
  const [on, setOn] = useState(false);
  const [bubble, setBubble] = useState<{ label: string; text: string | null } | null>(null);
  const asked = useRef(0);
  const pathname = usePathname();
  const insets = useSafeAreaInsets();

  const explain = useCallback(
    (target: Partial<HelpTarget> & { label: string }) => {
      const id = ++asked.current;
      setBubble({ label: target.label, text: null });
      const question = helpQuestion({ kind: "botón", region: "", text: "", ...target }, sectionOf(pathname));
      askPhoneHelp(SYSTEM, question)
        .then((answer) => id === asked.current && setBubble({ label: target.label, text: answer ?? HELP_NO_ANSWER }))
        .catch(() => id === asked.current && setBubble({ label: target.label, text: HELP_NO_ANSWER }));
    },
    [pathname],
  );

  const turn = useCallback((next: boolean) => {
    setOn(next);
    if (!next) {
      asked.current += 1;
      setBubble(null);
    }
  }, []);

  const value = useMemo(() => ({ on, setOn: turn, explain }), [on, turn, explain]);

  return (
    <HelpCtx.Provider value={value}>
      {children}
      {on && (
        <View pointerEvents="box-none" style={[styles.dock, { paddingBottom: insets.bottom + 8 }]}>
          {bubble && (
            <View accessibilityLiveRegion="polite" style={styles.bubble}>
              <T weight="medium" style={styles.bubbleTitle}>
                {bubble.label}
              </T>
              <T style={styles.bubbleText}>{bubble.text ?? "Pensando…"}</T>
            </View>
          )}
          <View style={styles.bar}>
            <IconHelp size={16} color={colors.accent} strokeWidth={ICON_STROKE} />
            <T style={styles.barText}>Ayuda: mantené apretado algo para que Daimon te lo explique.</T>
            <Pressable accessibilityRole="button" accessibilityLabel="Apagar la Ayuda" hitSlop={8} onPress={() => turn(false)}>
              <IconX size={16} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
            </Pressable>
          </View>
        </View>
      )}
    </HelpCtx.Provider>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 12, gap: 8 },
  bubble: { backgroundColor: colors.raised, borderRadius: 14, padding: 14, gap: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  bubbleTitle: { fontSize: 13.5, color: colors.ink },
  bubbleText: { fontSize: 13.5, lineHeight: 20, color: colors.inkSoft },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.keycap, borderRadius: radius.key, paddingHorizontal: 12, paddingVertical: 10 },
  barText: { flex: 1, fontSize: 12.5, color: colors.inkSoft },
});
