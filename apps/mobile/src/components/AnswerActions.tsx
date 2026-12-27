import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  IconCheck,
  IconCopy,
  IconPlayerStop,
  IconRefresh,
  IconThumbUp,
  IconThumbUpFilled,
  IconVolume,
} from "@tabler/icons-react-native";

import { colors, ICON_STROKE, radius } from "../theme";
import { useAnswerVoice } from "./AnswerVoice";
import { T } from "./ui";

/** Cuánto queda la tilde de «Copiado». */
const COPIED_MS = 1200;

/**
 * Los botones al pie de lo que contesta Daimon o un bot, los del escritorio (`AnswerActions` del
 * shell): copiar, leer en voz alta, 👍 (lo guarda en la memoria), reintentar (sólo la última
 * respuesta) y la hora. Lo que no se pasa no se muestra.
 */
export function AnswerActions({
  text,
  time,
  speechPath,
  onRate,
  onRetry,
}: {
  text: string;
  time?: string | null;
  /** Dónde da el host el audio de esta respuesta. Sin él no se ofrece leer. */
  speechPath?: string;
  /** El 👍: `true` si quedó guardado. Si se lanza, se avisa que no se pudo. */
  onRate?: () => Promise<boolean>;
  onRetry?: () => void;
}) {
  const voice = useAnswerVoice();
  const [copied, setCopied] = useState(false);
  const [rate, setRate] = useState<"idle" | "sending" | "up" | "skipped" | "error">("idle");
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
  }, []);

  const copy = () => {
    Clipboard.setStringAsync(text)
      .then(() => {
        setCopied(true);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
      })
      .catch((e: unknown) => console.warn("Daimon: no se pudo copiar:", e));
  };

  const reading = Boolean(speechPath) && voice?.reading === speechPath;
  const unread = Boolean(speechPath) && voice?.failed === speechPath;
  const speak = () => {
    if (!voice || !speechPath) return;
    if (reading) voice.stop();
    else voice.read(speechPath);
  };

  const thumb = () => {
    if (!onRate || rate === "sending" || rate === "up") return;
    setRate("sending");
    onRate()
      .then((saved) => setRate(saved ? "up" : "skipped"))
      .catch((e: unknown) => {
        console.warn("Daimon: no se pudo guardar el 👍:", e);
        setRate("error");
      });
  };

  return (
    <View style={styles.row}>
      <ActionKey label={copied ? "Copiado" : "Copiar"} onPress={copy}>
        {copied ? <IconCheck size={15} color={colors.ink} strokeWidth={ICON_STROKE} /> : <IconCopy size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />}
      </ActionKey>
      {speechPath && voice && (
        <ActionKey label={reading ? "Dejar de leer" : "Leer en voz alta"} onPress={speak}>
          {reading ? (
            <IconPlayerStop size={15} color={colors.ink} strokeWidth={ICON_STROKE} />
          ) : (
            <IconVolume size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
          )}
        </ActionKey>
      )}
      {onRate && (
        <ActionKey label={rate === "up" ? "Calificada como buena respuesta" : "Buena respuesta"} onPress={thumb}>
          {rate === "up" ? (
            <IconThumbUpFilled size={15} color={colors.ink} />
          ) : (
            <IconThumbUp size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
          )}
        </ActionKey>
      )}
      {onRetry && (
        <ActionKey label="Reintentar esta respuesta" onPress={onRetry}>
          <IconRefresh size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
        </ActionKey>
      )}
      {time ? <T style={styles.time}>{time}</T> : null}
      {unread && <T style={styles.note}>No se pudo leer en voz alta.</T>}
      {rate === "error" && <T style={styles.note}>No se pudo guardar.</T>}
      {/* Privada o sin memoria: no se guarda, y se dice (antes un 👍 que no hacía nada no avisaba). */}
      {rate === "skipped" && <T style={styles.note}>No se guarda: es privada o no hay memoria.</T>}
    </View>
  );
}

function ActionKey({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.key, pressed && { backgroundColor: colors.edge }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 2, marginLeft: -6 },
  key: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: radius.key - 4 },
  time: { fontSize: 11, color: colors.inkFaint, marginLeft: 6 },
  note: { fontSize: 11, color: colors.inkMuted, marginLeft: 6 },
});
