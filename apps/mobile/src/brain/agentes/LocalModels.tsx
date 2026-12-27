import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  canDownloadModel,
  downloadVerb,
  hardwareLine,
  MODEL_BRAND,
  MODEL_CATALOG_MAX_MISSES,
  MODEL_CATALOG_POLL_MS,
  modelHelp,
  modelStatusLine,
  type ModelCapability,
  type ModelCatalog,
  type ModelFit,
} from "@daimon/core";
import { IconCode, IconEye, IconMessage, IconPlayerPause, IconTextScan2, type Icon } from "@tabler/icons-react-native";

import { modelCatalogClient } from "../../bots/client";
import { HelpButton } from "../../components/HelpHint";
import { ModelLogo } from "../../components/ModelLogo";
import { T } from "../../components/ui";
import { colors, ICON_STROKE, radius } from "../../theme";
import { GroupLabel, InfoText } from "./parts";

/** El color va en el punto, nunca en el texto (como el escritorio). */
const FIT_DOT: Record<ModelFit, string> = { entra: "#10b981", "entra justo": "#f59e0b", "no entra": "#94a3b8" };

/** Lo que sabe hacer un modelo, con los mismos íconos y en el mismo orden que el escritorio. */
const CAPABILITIES: { id: ModelCapability; label: string; Icon: Icon }[] = [
  { id: "chat", label: "Conversa", Icon: IconMessage },
  { id: "images", label: "Ve imágenes", Icon: IconEye },
  { id: "captures", label: "Lee el texto de capturas", Icon: IconTextScan2 },
  { id: "code", label: "Programa", Icon: IconCode },
];

/** La marca del escritorio en el logo del teléfono: Daimon-O es el monitor (`provider` nulo). */
const LOGO_PROVIDER = { daimon: null, google: "google", qwen: "qwen" } as const;

/**
 * Modelos → Modelos locales, como el escritorio (`LocalModelTiles`): si cada modelo entra en la PC,
 * su descarga, y bajar, reanudar o pausar. Cancelar borra lo bajado a medias: se hace en la PC.
 */
export function LocalModels() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [help, setHelp] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const alive = useRef(true);
  const misses = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const loaded = await modelCatalogClient.catalog();
      if (!alive.current) return;
      misses.current = 0;
      setUnreachable(false);
      setCatalog(loaded);
    } catch (cause) {
      console.warn("Daimon: no se pudo leer el catálogo de modelos locales:", cause);
      misses.current += 1;
      if (alive.current && misses.current >= MODEL_CATALOG_MAX_MISSES) setUnreachable(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const downloading = catalog?.models.some((model) => model.download?.status === "running") ?? false;
  useEffect(() => {
    if (!downloading || unreachable) return;
    const timer = setInterval(() => void refresh(), MODEL_CATALOG_POLL_MS);
    return () => clearInterval(timer);
  }, [downloading, unreachable, refresh]);

  if (!catalog) return null;

  const act = async (id: string, action: () => Promise<unknown>) => {
    setFailure(null);
    setPending(id);
    try {
      await action();
    } catch (cause) {
      if (alive.current) setFailure({ id, text: cause instanceof Error ? cause.message : String(cause) });
    }
    await refresh();
    if (alive.current) setPending(null);
  };

  return (
    <View>
      <GroupLabel label="Modelos locales" help={hardwareLine(catalog.hardware)} />
      <View style={styles.list}>
        {catalog.models.map((model) => {
          const download = model.download;
          const active = download?.status === "running" || download?.status === "paused";
          const waiting = pending === model.id;
          const brand = MODEL_BRAND[model.id];
          return (
            <View key={model.id} style={styles.tile}>
              <View style={styles.tileRow}>
                {brand && <ModelLogo provider={LOGO_PROVIDER[brand]} size={22} />}
                <View style={styles.flex}>
                  <View style={styles.nameRow}>
                    <T numberOfLines={1} style={styles.name}>
                      {model.name}
                    </T>
                    <HelpButton label={model.name} open={help === model.id} onPress={() => setHelp((v) => (v === model.id ? null : model.id))} />
                  </View>
                  <View style={styles.statusRow}>
                    <View style={[styles.dot, { backgroundColor: FIT_DOT[model.fit] }]} />
                    <T numberOfLines={1} style={styles.status}>
                      {modelStatusLine(model, model.id === catalog.recommended)}
                    </T>
                  </View>
                </View>
                {download?.status === "running" && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Pausar la descarga de ${model.name}`} disabled={waiting} onPress={() => void act(model.id, () => modelCatalogClient.pause(model.id))} style={styles.key}>
                    <IconPlayerPause size={14} color={colors.ink} strokeWidth={ICON_STROKE} />
                  </Pressable>
                )}
                {canDownloadModel(model) && download?.status !== "running" && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`${downloadVerb(model)} ${model.name}`} disabled={waiting} onPress={() => void act(model.id, () => modelCatalogClient.start(model.id))} style={[styles.key, waiting && { opacity: 0.5 }]}>
                    <T weight="bold" style={styles.keyText}>
                      {downloadVerb(model)}
                    </T>
                  </Pressable>
                )}
              </View>
              {model.capabilities && (
                <View accessibilityLabel={`Qué hace ${model.name}`} style={styles.can}>
                  {CAPABILITIES.filter(({ id }) => model.capabilities!.includes(id)).map(({ id, label, Icon }) => (
                    <View key={id} accessible accessibilityLabel={label}>
                      <Icon size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                    </View>
                  ))}
                </View>
              )}
              {help === model.id && <InfoText>{modelHelp(model)}</InfoText>}
              {active && download && (
                <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.floor(download.progress * 100) }} style={styles.bar}>
                  <View style={[styles.barFill, { width: `${download.progress * 100}%` }]} />
                </View>
              )}
              {active && <InfoText>Cancelar y borrar lo bajado a medias se hace en la PC.</InfoText>}
            </View>
          );
        })}
      </View>
      {catalog.models
        .filter((model) => model.download?.status === "error" && model.download.error)
        .map((model) => (
          <InfoText key={model.id}>
            {model.name}: {model.download?.error}
          </InfoText>
        ))}
      {unreachable && <InfoText>El host dejó de responder: el avance no se actualiza. La descarga sigue en el host si él sigue andando.</InfoText>}
      {failure && (
        <InfoText>
          {catalog.models.find((model) => model.id === failure.id)?.name}: {failure.text}
        </InfoText>
      )}
      {catalog.recommended === null && <InfoText>Ningún modelo local entra en este equipo: Daimon puede trabajar con la nube.</InfoText>}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  list: { gap: 8 },
  tile: { backgroundColor: colors.userBubble, borderRadius: 12, padding: 12, gap: 8 },
  tileRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 14, color: colors.ink },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  status: { flexShrink: 1, fontSize: 11.5, color: colors.inkFaint },
  key: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: radius.key, backgroundColor: colors.keycap },
  keyText: { fontSize: 13, color: colors.ink },
  can: { flexDirection: "row", alignItems: "center", gap: 8 },
  bar: { height: 4, borderRadius: 2, backgroundColor: colors.field, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 2, backgroundColor: colors.accent },
});
