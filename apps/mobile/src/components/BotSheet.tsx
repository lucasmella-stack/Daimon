import { useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { tidyMission, type Bot, type BotChanges } from "@daimon/core";
import { IconCheck } from "@tabler/icons-react-native";

import { useBots } from "../bots/BotsProvider";
import { EYE_STYLES, SHELL_COLORS } from "../bots/monitors";
import { colors, font, radius } from "../theme";
import { SlidePanel } from "./SlidePanel";
import { ModelPicker } from "./ModelPicker";
import { MonitorAvatar, T } from "./ui";

/**
 * Editar un bot: entra desde la izquierda a pantalla completa, y ahí se le cambia la
 * carcasa, los ojos, el nombre, el modelo, la misión y la personalidad. El monitor de
 * arriba muestra cómo va quedando; nada se guarda hasta tocar Guardar. Sus conexiones y
 * lo programado tienen su pantalla (`app/bot/[bot].tsx`).
 */
export function BotSheet({
  bot,
  onClose,
  onSave,
}: {
  bot: Bot;
  onClose: () => void;
  /** Guarda los cambios; devuelve el motivo si el host los rechazó. */
  onSave: (changes: BotChanges) => Promise<string | null>;
}) {
  const [name, setName] = useState(bot.name);
  // Ordenada en renglones para leerla; mientras no se toque, la guardada queda como está.
  const tidy = tidyMission(bot.mission);
  const [mission, setMission] = useState(tidy);
  const [missionHeight, setMissionHeight] = useState(0);
  const [personality, setPersonality] = useState(bot.personality);
  const [eyes, setEyes] = useState(bot.eye_style);
  const [shell, setShell] = useState(bot.shell_color);
  const [choice, setChoice] = useState({ model: bot.model, effort: bot.effort });
  const { catalog, refreshCatalog } = useBots();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sólo viaja lo que cambió: el host valida cada campo que recibe.
  const changes: BotChanges = {};
  if (name.trim() !== bot.name) changes.name = name.trim();
  if (mission.trim() !== tidy) changes.mission = mission.trim();
  if (personality.trim() !== bot.personality) changes.personality = personality.trim();
  if (eyes !== bot.eye_style) changes.eye_style = eyes;
  if (shell !== bot.shell_color) changes.shell_color = shell;
  if (choice.model !== bot.model) changes.model = choice.model;
  if (choice.effort !== bot.effort) changes.effort = choice.effort;
  const dirty = Object.keys(changes).length > 0;
  const canSave = dirty && !saving && name.trim().length > 0 && mission.trim().length > 0;

  const save = async (close: () => void) => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const problem = await onSave(changes);
    setSaving(false);
    if (problem) setError(problem);
    else close();
  };

  return (
    <SlidePanel
      title="Editar"
      onClosed={onClose}
      action={(close) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Guardar"
          accessibilityState={{ disabled: !canSave }}
          disabled={!canSave}
          onPress={() => void save(close)}
          style={[styles.save, !canSave && { opacity: 0.35 }]}
        >
          <IconCheck size={18} color={colors.surface} strokeWidth={2} />
          <T weight="bold" style={{ color: colors.surface, fontSize: 14 }}>
            {saving ? "Guardando" : "Guardar"}
          </T>
        </Pressable>
      )}
    >
      {() => (
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.preview}>
              <MonitorAvatar eyeStyle={eyes} shellColor={shell} size={128} />
            </View>

            <T style={styles.label}>Nombre</T>
            <TextInput
              value={name}
              onChangeText={setName}
              maxLength={60}
              accessibilityLabel="Nombre"
              placeholderTextColor={colors.inkFaint}
              style={styles.input}
            />

            <T style={styles.label}>Modelo</T>
            <ModelPicker value={choice} catalog={catalog} onChange={setChoice} onOpen={refreshCatalog} />

            <T style={styles.label}>Carcasa</T>
            <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel="Carcasa">
              {SHELL_COLORS.map((color) => {
                const selected = color.id === shell;
                return (
                  <Pressable
                    key={color.id}
                    accessibilityRole="radio"
                    accessibilityLabel={color.label}
                    accessibilityState={{ checked: selected }}
                    onPress={() => setShell(color.id)}
                    style={[styles.swatchRing, selected && { borderColor: colors.ink }]}
                  >
                    <View style={[styles.swatch, { backgroundColor: color.swatch }]} />
                  </Pressable>
                );
              })}
            </View>
            <T style={styles.picked}>{SHELL_COLORS.find((color) => color.id === shell)?.label}</T>

            <T style={styles.label}>Ojos</T>
            <View style={styles.eyes} accessibilityRole="radiogroup" accessibilityLabel="Ojos">
              {EYE_STYLES.map((style) => {
                const selected = style.id === eyes;
                return (
                  <Pressable
                    key={style.id}
                    accessibilityRole="radio"
                    accessibilityLabel={style.label}
                    accessibilityState={{ checked: selected }}
                    onPress={() => setEyes(style.id)}
                    style={[styles.eye, selected && styles.eyeOn]}
                  >
                    <MonitorAvatar eyeStyle={style.id} shellColor={shell} size={44} />
                    <T weight={selected ? "medium" : "regular"} style={{ fontSize: 13, color: selected ? colors.ink : colors.inkMuted }}>
                      {style.label}
                    </T>
                  </Pressable>
                );
              })}
            </View>

            <T style={styles.label}>Misión</T>
            <TextInput
              value={mission}
              onChangeText={setMission}
              multiline
              // Crece con el texto: se lee entera, sin una barra adentro de otra. En el teléfono crece sola.
              scrollEnabled={false}
              onContentSizeChange={(event) => Platform.OS === "web" && setMissionHeight(event.nativeEvent.contentSize.height)}
              maxLength={4000}
              accessibilityLabel="Misión"
              placeholderTextColor={colors.inkFaint}
              style={[styles.input, styles.area, missionHeight > 0 && { height: missionHeight }]}
            />

            <T style={styles.label}>Personalidad</T>
            <TextInput
              value={personality}
              onChangeText={setPersonality}
              maxLength={500}
              accessibilityLabel="Personalidad"
              placeholder="Su tono, en una frase"
              placeholderTextColor={colors.inkFaint}
              style={styles.input}
            />

            {error && (
              <T accessibilityRole="alert" style={styles.error}>
                {error}
              </T>
            )}
          </ScrollView>
      )}
    </SlidePanel>
  );
}

const styles = StyleSheet.create({
  save: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: radius.key,
    backgroundColor: colors.ink,
  },
  body: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 36 },
  preview: { alignItems: "center", paddingVertical: 20 },
  label: { fontSize: 12, color: colors.inkFaint, textTransform: "uppercase", letterSpacing: 1, marginTop: 18, marginBottom: 8 },
  input: {
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 21,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  area: { minHeight: 110, paddingVertical: 12, lineHeight: 22, textAlignVertical: "top" },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  swatchRing: { padding: 3, borderRadius: radius.key + 3, borderWidth: 2, borderColor: "transparent" },
  // De 30: con el aro, entran siete por renglón en un teléfono angosto (13 colores = 7 + 6).
  swatch: { width: 30, height: 30, borderRadius: radius.key - 2 },
  picked: { fontSize: 13, color: colors.inkMuted, marginTop: 8 },
  eyes: { flexDirection: "row", gap: 10 },
  eye: {
    flex: 1,
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
  eyeOn: { backgroundColor: colors.keycap, borderColor: colors.divider },
  error: { fontSize: 13, color: colors.danger, marginTop: 14 },
});
