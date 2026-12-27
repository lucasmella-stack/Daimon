import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { IconTrash } from "@tabler/icons-react-native";
import { useRouter } from "expo-router";

import { useBots } from "../bots/BotsProvider";
import { fetchAccount } from "../bots/client";
import { AppStep, CompanionStep, Group, OwnStep, Row, TalkStep, YouStep } from "../settings/SettingsSteps";
import { useSharedSettings } from "../settings/useSharedSettings";
import { useProfile } from "../settings/useProfile";
import { colors, ICON_STROKE, radius } from "../theme";
import { SlidePanel } from "./SlidePanel";
import { ModelPicker } from "./ModelPicker";
import { KeyButton, MonitorAvatar, T } from "./ui";

const STEPS = [
  { id: "companion", label: "Tu compañero" },
  { id: "you", label: "Vos" },
  { id: "talk", label: "Cómo te habla" },
  { id: "own", label: "Proactividad" },
  { id: "app", label: "La app" },
] as const;

type Step = (typeof STEPS)[number]["id"];

/**
 * Ajustes, los del escritorio en el teléfono: los cinco pasos en
 * el mismo orden, leídos y guardados en el host, así lo que se cambia acá se ve en la PC y al revés.
 * Lo que sólo existe en la PC (atajos, manos, caché de audio, fuente) se dice en su lugar. Al final de
 * «La app», lo de los bots del teléfono: su modelo por defecto y los archivados.
 */
export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const bots = useBots();
  const { profile, setName } = useProfile();
  const shared = useSharedSettings();
  const [step, setStep] = useState<Step>("companion");
  const [account, setAccount] = useState<{ name: string; email: string } | null>(null);
  /** El bot archivado que se pidió eliminar: se confirma en su fila. */
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAccount()
      .then((value) => alive && setAccount(value))
      .catch((cause: unknown) => {
        console.warn("Daimon: no se pudo leer la cuenta:", cause);
        if (alive) setAccount(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <SlidePanel title="Ajustes" onClosed={onClose}>
      {(close) => (
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.steps}>
            {STEPS.map((item, index) => {
              const on = item.id === step;
              return (
                <Pressable key={item.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setStep(item.id)} style={[styles.step, on && styles.stepOn]}>
                  <T style={[styles.stepNumber, on && styles.stepTextOn]}>{index + 1}</T>
                  <T style={[styles.stepText, on && styles.stepTextOn]}>{item.label}</T>
                </Pressable>
              );
            })}
          </ScrollView>

          {shared.error && <T style={styles.error}>{shared.error}</T>}
          {!shared.settings && !shared.error && <T style={styles.hint}>Leyendo los Ajustes de la PC…</T>}
          {shared.settings && step === "companion" && <CompanionStep settings={shared.settings} update={shared.update} />}
          {shared.settings && step === "you" && <YouStep settings={shared.settings} update={shared.update} account={account} phoneName={profile.name} onPhoneName={setName} />}
          {shared.settings && step === "talk" && <TalkStep settings={shared.settings} update={shared.update} />}
          {shared.settings && step === "own" && <OwnStep settings={shared.settings} update={shared.update} />}
          {shared.settings && step === "app" && (
            <AppStep settings={shared.settings} update={shared.update}>
              <Group label="Bots">
                <Row title="Modelo por defecto" help="El de Mr. Bot Boss, y con el que nace cada bot." description={bots.settings === null ? "No pude leerlo del host." : undefined} />
                <ModelPicker value={bots.settings} catalog={bots.catalog} onOpen={bots.refreshCatalog} onChange={(next) => void bots.setSettings(next)} label="Modelo por defecto" />
                <Row title="Bots archivados" help="Un bot se archiva desde los tres puntos de su charla." description={bots.archived.length === 0 ? "No hay ninguno." : undefined} />
                {bots.archived.map((bot) => (
                  <View key={bot.id} style={styles.row}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Abrir la charla de ${bot.name}`}
                      onPress={() => {
                        close();
                        router.push({ pathname: "/chat/[thread]", params: { thread: bot.id } });
                      }}
                      style={({ pressed }) => [styles.rowWho, pressed && { opacity: 0.6 }]}
                    >
                      <MonitorAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={36} />
                      <T numberOfLines={1} style={styles.rowName}>
                        {bot.name}
                      </T>
                    </Pressable>
                    {removing === bot.id ? (
                      // Borrar no tiene vuelta atrás: se confirma en la misma fila, como al quitar un documento.
                      <>
                        <T style={styles.ask}>¿Para siempre?</T>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Eliminar a ${bot.name} para siempre`}
                          onPress={() => {
                            setRemoving(null);
                            void bots.remove(bot.id);
                          }}
                          style={({ pressed }) => [styles.restore, pressed && { opacity: 0.6 }]}
                        >
                          <T weight="medium" style={{ fontSize: 14, color: colors.danger }}>
                            Eliminar
                          </T>
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityLabel="No eliminar" onPress={() => setRemoving(null)} style={({ pressed }) => [styles.restore, pressed && { opacity: 0.6 }]}>
                          <T weight="medium" style={{ fontSize: 14 }}>
                            No
                          </T>
                        </Pressable>
                      </>
                    ) : (
                      <>
                        <Pressable accessibilityRole="button" accessibilityLabel={`Restaurar a ${bot.name}`} onPress={() => void bots.restore(bot.id)} style={({ pressed }) => [styles.restore, pressed && { opacity: 0.6 }]}>
                          <T weight="medium" style={{ fontSize: 14 }}>
                            Restaurar
                          </T>
                        </Pressable>
                        <KeyButton label={`Eliminar a ${bot.name}`} size={36} plain onPress={() => setRemoving(bot.id)}>
                          <IconTrash size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                        </KeyButton>
                      </>
                    )}
                  </View>
                ))}
                {/* Si el host no deja (el bot contesta, o tiene computadora), acá se lee por qué. */}
                {bots.listError && bots.archived.length > 0 && <T style={styles.error}>{bots.listError}</T>}
              </Group>
            </AppStep>
          )}
        </ScrollView>
      )}
    </SlidePanel>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 36 },
  steps: { gap: 6, paddingVertical: 4 },
  step: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  // La tecla elegida del escritorio (`.keycap`): relleno sólido un escalón más claro, sin borde en
  // los temas oscuros y con una sombra corta abajo, como una pieza levantada.
  stepOn: {
    backgroundColor: colors.keycap,
    borderWidth: colors.light ? StyleSheet.hairlineWidth : 0,
    borderColor: colors.edge,
    boxShadow: colors.light ? "0 1px 3px -1px rgba(0,0,0,0.14)" : "inset 0 1px 0 rgba(255,255,255,0.06), 0 1px 2px rgba(0,0,0,0.45)",
  },
  stepNumber: { fontSize: 11, color: colors.inkFaint, fontVariant: ["tabular-nums"] },
  stepText: { fontSize: 13.5, color: colors.inkMuted },
  stepTextOn: { color: colors.keycapInk },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, marginTop: 12 },
  hint: { fontSize: 13, lineHeight: 19, color: colors.inkMuted, marginTop: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  rowWho: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 },
  rowName: { flexShrink: 1, fontSize: 15, color: colors.inkSoft },
  ask: { fontSize: 12.5, color: colors.inkMuted },
  restore: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
});
