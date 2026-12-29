import { useEffect, useState, type ReactNode } from "react";
import { AppState, Image, StyleSheet, View } from "react-native";
import {
  CHAT_ROUTE_SHORT,
  cloudLine,
  cpuValue,
  gpuValue,
  hearingLine,
  localLine,
  ramValue,
  SERVICE_LABEL,
  SYSTEM_HEALTH_POLL_MS,
  type PhoneStatus,
  type SystemHealth,
  type WhisperState,
} from "@daimon/core";
import {
  IconCloud,
  IconCpu,
  IconCpu2,
  IconDeviceLaptop,
  IconMessage,
  IconMicrophone,
  IconStack2,
  IconVolume,
  type Icon,
} from "@tabler/icons-react-native";

import { fetchStatus, fetchSystemHealthOfPc, sensesClient } from "../bots/client";
import { createPoller } from "./poller";
import { colors, ICON_STROKE } from "../theme";
import { T } from "../components/ui";

/** Lo mismo que el escritorio: «Conectado» se vuelve a pedir cada 8 s (`useHealth`). */
const CONNECTED_POLL_MS = 8000;

type Dot = "up" | "down" | "checking" | "off";

const DOT_COLOR: Record<Dot, string> = {
  up: colors.ok,
  down: colors.danger,
  checking: "#fbbf24",
  off: colors.inkFaint,
};

/**
 * Pide `load` ahora y cada `everyMs` mientras la app está al frente; en segundo plano no pide, y al
 * volver pide enseguida (como el escritorio con la ventana oculta).
 */
function usePolling<V>(load: (signal: AbortSignal) => Promise<V>, everyMs: number): { data: V | null; error: string | null } {
  const [state, setState] = useState<{ data: V | null; error: string | null }>({ data: null, error: null });
  useEffect(() => {
    const poller = createPoller(load, everyMs, {
      onData: (data) => setState({ data, error: null }),
      onError: (error) => setState((previous) => ({ data: previous.data, error })),
    });
    poller.start();
    const listener = AppState.addEventListener("change", (next) => (next === "active" ? poller.start() : poller.stop()));
    return () => {
      listener.remove();
      poller.stop();
    };
  }, [load, everyMs]);
  return state;
}

function Line({ icon: LineIcon, lead, dot, label, value }: { icon?: Icon; lead?: ReactNode; dot?: Dot; label: string; value: string }) {
  return (
    <View style={styles.line} accessible accessibilityLabel={`${label}: ${value}`}>
      {dot && <View style={[styles.dot, { backgroundColor: DOT_COLOR[dot] }]} />}
      {LineIcon && <LineIcon size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />}
      {lead}
      <T style={styles.label}>{label}</T>
      <T style={styles.value} numberOfLines={1}>
        {value}
      </T>
    </View>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.section} accessibilityLabel={label}>
      <T style={styles.sectionLabel}>{label.toUpperCase()}</T>
      {children}
    </View>
  );
}

function HealthLines() {
  const { data, error } = usePolling<SystemHealth>(fetchSystemHealthOfPc, SYSTEM_HEALTH_POLL_MS);
  if (!data) return <Line label="Host" value={error ? "sin respuesta" : "…"} />;
  if (!data.supported) return <Line label="Equipo" value="sin datos" />;
  return (
    <>
      <Line icon={IconCpu} label="CPU" value={cpuValue(data)} />
      <Line icon={IconStack2} label="RAM" value={ramValue(data)} />
      <Line icon={IconCpu2} label="GPU" value={gpuValue(data)} />
      {data.gpu_name && (
        <T style={styles.sub} numberOfLines={1}>
          {data.gpu_name}
        </T>
      )}
    </>
  );
}

interface Connected extends PhoneStatus {
  /** Sólo se pide si el oído no contesta: dice si se cayó o si falta instalarlo. */
  whisper: WhisperState | null;
}

async function fetchConnected(): Promise<Connected> {
  const status = await fetchStatus();
  if (status.stt === "up") return { ...status, whisper: null };
  const whisper = await sensesClient.whisper().catch((cause: unknown) => {
    console.warn("Daimon: no se pudo leer el oído de la PC:", cause);
    return null;
  });
  return { ...status, whisper };
}

function ConnectedLines() {
  const { data, error } = usePolling<Connected>(fetchConnected, CONNECTED_POLL_MS);
  if (!data) return <Line label="Host" value={error ? "sin respuesta" : "…"} />;
  const local = localLine(data.local, data.chat_route);
  const cloud = cloudLine(data.cloud);
  const hearing = hearingLine(data.stt, data.whisper);
  return (
    <>
      <Line dot={local.dot} icon={IconDeviceLaptop} label="Local" value={local.value} />
      <Line dot={cloud.dot} icon={IconCloud} label="Nube" value={cloud.value} />
      <Line dot={data.voice} icon={IconVolume} label="Voz" value={SERVICE_LABEL[data.voice]} />
      <Line dot={hearing.dot} icon={IconMicrophone} label="Whisper" value={hearing.value} />
      {data.chat_route && <Line dot="off" icon={IconMessage} label="Chat" value={CHAT_ROUTE_SHORT[data.chat_route]} />}
    </>
  );
}

/**
 * Los tres bloques de estado del Cerebro, como la barra del escritorio (`KernelSidebarStatus`): la salud del equipo en vivo, lo conectado y los dispositivos.
 * Monocromo; el color queda en los puntos de estado.
 */
export function BrainStatus() {
  return (
    <View style={styles.blocks}>
      <Section label="Salud del equipo">
        <HealthLines />
      </Section>
      <Section label="Conectado">
        <ConnectedLines />
      </Section>
      <Section label="Dispositivos">
        {/* El hårband todavía no se usa: el escritorio también lo muestra apagado. */}
        <Line
          dot="off"
          lead={<Image source={require("../../../shell/public/harband-icono.webp")} style={styles.harband} tintColor={colors.inkMuted} />}
          label="Hårband"
          value="apagado"
        />
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: 6, paddingHorizontal: 8, paddingBottom: 8 },
  // Los bloques del tablero del escritorio (`DECK_SURFACE`): relleno apenas más claro, sin borde.
  section: { backgroundColor: colors.userBubble, borderRadius: 12, paddingVertical: 8 },
  sectionLabel: { fontSize: 10.5, letterSpacing: 0.6, color: colors.inkFaint, paddingHorizontal: 12, paddingBottom: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 5 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  label: { fontSize: 13, color: colors.inkMuted },
  value: { flex: 1, minWidth: 0, textAlign: "right", fontSize: 13, color: colors.inkSoft, fontVariant: ["tabular-nums"] },
  sub: { fontSize: 11, color: colors.inkFaint, paddingLeft: 35, paddingRight: 12, marginTop: -2 },
  harband: { height: 12, width: 17 },
});
