import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  LOCAL_TARGET,
  parseSlotValue,
  PHONE_STT_FALLBACKS,
  phoneSttValue,
  senseValue,
  sttOptions,
  localModelName,
  senseRouteText,
  SERVICE_LABEL,
  whisperSize,
  whisperSummary,
  type PhoneStatus,
  type PhoneSttState,
  type ProviderConnectionSummary,
  type SenseRoute,
  type WhisperState,
} from "@daimon/core";

import { agentsClient, fetchStatus, sensesClient, teamClient } from "../bots/client";
import { saveFallback } from "../bots/whoListens";
import { SelectKey } from "../components/controls";
import { T } from "../components/ui";
import { colors, radius } from "../theme";
import { GroupLabel } from "./agentes/parts";


/** Mientras el oído baja o reinicia, se vuelve a pedir seguido. */
const BUSY_POLL_MS = 1500;

interface StackState {
  whisper: WhisperState | null;
  whisperFailed: boolean;
  routes: { vision: SenseRoute | null; stt: SenseRoute | null; tts: SenseRoute | null };
  connections: ProviderConnectionSummary[];
  status: PhoneStatus | null;
  phoneStt: PhoneSttState | null;
}

function Row({ title, detail, children }: { title: string; detail?: string; children?: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.flex}>
        <T style={styles.rowTitle}>{title}</T>
        {detail ? <T style={styles.rowDetail}>{detail}</T> : null}
      </View>
      {children}
    </View>
  );
}

/** Un botón chico: `text` es lo que se lee, `label` lo que dice el lector de pantalla. */
function Key({ text, label, onPress, disabled }: { text: string; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[styles.key, disabled && { opacity: 0.5 }]}>
      <T style={styles.keyText}>{text}</T>
    </Pressable>
  );
}

/**
 * Cerebro → Modelos (lo que era Stack) en el teléfono, como el del escritorio (`StackPanel`): la voz, la transcripción y
 * la visión. Desde acá se instala o se elige un modelo de Whisper, se elige el oído de la PC, el del
 * teléfono y su respaldo (20/12), y la visión vuelve al modelo local; la voz y un modelo de la nube
 * para ver se eligen en la PC. Las explicaciones van en el «?» de cada grupo, como en el escritorio.
 */
export function StackView({ embedded = false }: { embedded?: boolean } = {}) {
  // Dentro de Modelos va sin su propio desplazamiento: lo pone la pantalla que junta las dos.
  const Root = embedded ? View : ScrollView;
  const [state, setState] = useState<StackState>({ whisper: null, whisperFailed: false, routes: { vision: null, stt: null, tts: null }, connections: [], status: null, phoneStt: null });
  const [models, setModels] = useState<Record<string, string[]>>({});
  const asked = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [whisper, vision, stt, tts, connections, status, phoneStt] = await Promise.allSettled([
      sensesClient.whisper(),
      sensesClient.sense("vision"),
      sensesClient.sense("stt"),
      sensesClient.sense("tts"),
      agentsClient.connections(),
      fetchStatus(),
      sensesClient.phoneStt(),
    ]);
    const value = <V,>(result: PromiseSettledResult<V>): V | null => (result.status === "fulfilled" ? result.value : null);
    setState({
      whisper: value(whisper),
      whisperFailed: whisper.status === "rejected",
      routes: { vision: value(vision), stt: value(stt), tts: value(tts) },
      connections: value(connections) ?? [],
      status: value(status),
      phoneStt: value(phoneStt),
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // El catálogo de cada conexión con clave, una vez: de ahí salen los modelos que transcriben.
  useEffect(() => {
    for (const connection of state.connections) {
      if (!connection.api_key_configured || asked.current.has(connection.id)) continue;
      asked.current.add(connection.id);
      void teamClient
        .models(connection.id)
        .then((found) => setModels((current) => ({ ...current, [connection.id]: found })))
        // Sin catálogo, esa conexión no ofrece modelos: queda anotado, no es un error de la pantalla.
        .catch((cause: unknown) => console.warn(`Daimon: sin catálogo de ${connection.label}:`, cause instanceof Error ? cause.message : cause));
    }
  }, [state.connections]);

  const working = Boolean(state.whisper?.restarting || state.whisper?.models.some((model) => model.download?.state === "downloading"));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void refresh(), BUSY_POLL_MS);
    return () => clearInterval(timer);
  }, [working, refresh]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
    await refresh();
  };

  const { whisper, routes, connections, status, phoneStt } = state;
  const pcValue = routes.stt ? senseValue(routes.stt) : "";
  const phoneValue = phoneStt ? phoneSttValue(phoneStt) : "";
  const pcOptions = sttOptions(connections, models, "pc", { value: pcValue, label: routes.stt?.model ?? null });
  const phoneOptions = sttOptions(connections, models, "phone", { value: phoneValue, label: phoneStt?.route.model ?? null });
  const sttCloud = Boolean(routes.stt && routes.stt.target !== LOCAL_TARGET && routes.stt.available !== false);
  const visionCloud = Boolean(routes.vision && routes.vision.target !== LOCAL_TARGET);
  const localModel = status?.local.model ? localModelName(status.local.model) : null;

  return (
    <Root {...(embedded ? { style: styles.content } : { contentContainerStyle: styles.content })}>
      {message && (
        <T accessibilityLiveRegion="polite" style={styles.message} onPress={() => setMessage(null)}>
          {message}
        </T>
      )}

      <GroupLabel label="Voz" help="La voz que usa Daimon (Piper, XTTS o la nube) se elige en la PC: es una preferencia de esa ventana." />
      <Row title="Servicio de voz" detail={status ? SERVICE_LABEL[status.voice] : "…"} />
      <Row title="Con qué habla" detail={senseRouteText(routes.tts, connections)} />

      <GroupLabel
        label="Transcripción"
        help="Con qué se pasa a texto lo que dictás. La PC y el teléfono pueden usar oídos distintos. Con un modelo de una API, el audio se manda a ese proveedor; con Whisper queda en la PC. Si la PC no está, el teléfono no dicta, salvo que elijas Android: dicta sin la PC, pero el audio pasa por Google."
      />
      <Row title="En la PC" detail={senseRouteText(routes.stt, connections)}>
        <SelectKey label="Oído de la PC" value={pcValue} options={pcOptions} disabled={busy || !routes.stt} onChange={(next) => {
          const { target, model } = parseSlotValue(next);
          void act(() => sensesClient.setStt(target, model));
        }} />
      </Row>
      <Row title="En el teléfono">
        <SelectKey label="Oído del teléfono" value={phoneValue} options={phoneOptions} disabled={busy || !phoneStt} onChange={(next) => {
          const { target, model } = parseSlotValue(next);
          void act(() => sensesClient.setPhoneStt(target, model));
        }} />
      </Row>
      <Row title="Si la PC no está">
        <SelectKey label="Si la PC no está" value={phoneStt?.fallback ?? ""} options={PHONE_STT_FALLBACKS} disabled={busy || !phoneStt} onChange={(next) =>
            void act(async () => {
              await sensesClient.setPhoneSttFallback(next);
              // El teléfono se lo guarda: cuando la PC no está, no hay a quién preguntárselo.
              await saveFallback(next);
            })
          } />
      </Row>
      <Row title="whisper.cpp" detail={whisperSummary(whisper, state.whisperFailed).replace(/^Whisper · /, "")} />
      {whisper?.models.map((model) => {
        const downloading = model.download?.state === "downloading";
        const running = whisper.running === model.id && !whisper.restarting;
        return (
          <Row key={model.id} title={model.label} detail={downloading ? `bajando… ${model.download!.percent} %` : model.installed ? "instalado" : whisperSize(model.size_mb)}>
            {running ? (
              <T style={styles.inUse}>{sttCloud ? "andando" : "en uso"}</T>
            ) : (
              <Key
                text={model.installed ? "Usar" : "Instalar"}
                label={`${model.installed ? "Usar" : "Instalar"} ${model.label}`}
                disabled={busy || downloading || whisper.restarting}
                onPress={() => void act(() => (model.installed ? sensesClient.activateWhisper(model.id) : sensesClient.installWhisper(model.id)))}
              />
            )}
          </Row>
        );
      })}

      <GroupLabel label="Visión" help="Con la nube elegida, las imágenes se mandan a ese proveedor; volver al local las deja en la PC. Elegir un modelo de la nube para ver se hace en la PC, en Cerebro → Modelos." />
      <Row title="Con qué ve una imagen" detail={visionCloud ? senseRouteText(routes.vision, connections) : localModel ? `en esta PC · ${localModel}` : senseRouteText(routes.vision, connections)}>
        {visionCloud && <Key text="Usar local" label="Volver la visión al modelo local" disabled={busy} onPress={() => void act(() => sensesClient.visionToLocal())} />}
      </Row>
    </Root>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: 12, paddingBottom: 32 },
  message: { fontSize: 12.5, lineHeight: 18, color: colors.inkSoft, backgroundColor: colors.raised, borderRadius: 8, padding: 10, marginBottom: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  rowTitle: { fontSize: 14, color: colors.ink },
  rowDetail: { fontSize: 12, color: colors.inkMuted, marginTop: 2 },
  key: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.key, backgroundColor: colors.keycap },
  keyText: { fontSize: 13, color: colors.ink },
  inUse: { fontSize: 12, color: colors.ok },
});
