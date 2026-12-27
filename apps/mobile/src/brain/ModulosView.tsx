import { useState } from "react";
import { IconChevronDown, IconChevronRight, IconPlus } from "@tabler/icons-react-native";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import {
  isModuleEnabled,
  isPromptModule,
  MAX_MANUAL_CHARS,
  MODULE_STATUS_LABEL,
  moduleDescription,
  moduleDetailRows,
  moduleEngineLabel,
  moduleLabel,
  MODULE_THEMES,
  moduleTheme,
  newModuleReady,
  parseKeywords,
  tokenLabel,
  type KernelModule,
  type ModuleTheme,
  type ModuleThemeId,
  type NewModuleInput,
  type NewModuleResult,
} from "@daimon/core";

import { assetBlob } from "../files/assetBlob";
import { colors, font, mono, radius } from "../theme";
import { SlidePanel } from "../components/SlidePanel";
import { Switch } from "../components/Switch";
import { T } from "../components/ui";
import { GroupLabel } from "./agentes/parts";
import { moduleIcon } from "./moduleIcons";
import { byLabel, powerCount, toggleTheme } from "./modulesList";
import { useKernel } from "./useKernel";

function TextButton({ label, onPress, primary = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.buttonPrimary, (pressed || disabled) && { opacity: disabled ? 0.45 : 0.75 }]}
    >
      <T weight="bold" style={[styles.buttonText, primary && styles.buttonTextPrimary]}>{label}</T>
    </Pressable>
  );
}

function PowerSwitch({ module, onToggle }: { module: KernelModule; onToggle: () => void }) {
  const enabled = isModuleEnabled(module);
  return (
    <Switch
      value={enabled}
      onChange={onToggle}
      disabled={isPromptModule(module)}
      label={enabled ? `Apagar ${module.name}` : `Encender ${module.name}`}
    />
  );
}

/**
 * Una baldosa: tocarla abre el detalle; el interruptor decide si el chat lo usa. El ícono y el
 * interruptor van arriba y el nombre abajo, a todo el ancho: al lado del interruptor se cortaba
 * («brainstormi…»).
 */
function ModuleTile({ module, onOpen, onToggle }: { module: KernelModule; onOpen: () => void; onToggle: () => void }) {
  const enabled = isModuleEnabled(module);
  const Icon = moduleIcon(module);
  return (
    <View style={styles.tile}>
      {/* El toque que abre el detalle va debajo de todo, y el interruptor encima y aparte: anidado,
          prender o apagar abría también el detalle. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${moduleLabel(module)}: ver el detalle`}
        onPress={onOpen}
        style={({ pressed }) => [StyleSheet.absoluteFill, styles.tilePress, pressed && { backgroundColor: colors.keycap }]}
      />
      <View style={styles.tileTop} pointerEvents="box-none">
        <View pointerEvents="none">
          <Icon size={20} color={enabled ? colors.inkSoft : colors.inkFaint} strokeWidth={1.6} />
        </View>
        <PowerSwitch module={module} onToggle={onToggle} />
      </View>
      <View pointerEvents="none" style={styles.tileText}>
        <T numberOfLines={2} style={[styles.tileName, !enabled && { color: colors.inkMuted }]}>
          {moduleLabel(module)}
        </T>
        <T style={styles.tileSub}>
          {tokenLabel(module.corpusTokens)} · {moduleEngineLabel(module)}
        </T>
      </View>
    </View>
  );
}

function ModuleDetail({ module, onToggle }: { module: KernelModule; onToggle: () => void }) {
  const prompt = isPromptModule(module);
  return (
    <View>
      <View style={styles.detailHead}>
        <View style={styles.flex}>
          <T weight="medium" style={styles.detailTitle}>
            {module.domain || moduleLabel(module)}
          </T>
          <T style={styles.detailText}>{moduleDescription(module)}</T>
        </View>
      </View>
      <View style={styles.badges}>
        <T style={styles.badge}>{MODULE_STATUS_LABEL[module.status]}</T>
        {prompt && <T style={styles.badge}>prompt de agente</T>}
      </View>
      {/* Lo único que se hace acá va primero; los datos, después. */}
      {!prompt && (
        <View style={[styles.detailRow, styles.switchRow]}>
          <View style={styles.flex}>
            <T style={styles.detailRowTitle}>Encendido</T>
            <T style={styles.detailText}>Si está apagado, el chat nunca lo usa, aunque la pregunta lo nombre.</T>
          </View>
          <PowerSwitch module={module} onToggle={onToggle} />
        </View>
      )}
      {moduleDetailRows(module).map((row) => (
        <View key={row.title} style={styles.detailRow}>
          <T style={styles.detailRowTitle}>{row.title}</T>
          <T style={[styles.detailRowValue, row.mono && { fontFamily: mono.regular }]}>{row.value}</T>
        </View>
      ))}
    </View>
  );
}

/**
 * Crear un módulo desde el teléfono, como el formulario del escritorio (`NewModuleForm`): nombre,
 * las palabras que lo disparan y el manual (escrito o cargado de un archivo). El host lo escribe
 * donde host-rs lo lee y se lo recarga: el chat lo usa desde el próximo mensaje, por texto.
 */
function NewModuleForm({
  theme,
  onCreate,
  onDone,
}: {
  theme: ModuleTheme;
  onCreate: (input: NewModuleInput) => Promise<NewModuleResult>;
  onDone: (id: string | null) => void;
}) {
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Creado pero sin recargar en host-rs: queda guardado, se avisa y no se deja crear dos veces.
  const [pendingId, setPendingId] = useState<string | null>(null);

  const loadFile = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ type: ["text/plain", "text/markdown", "text/*"], copyToCacheDirectory: true, multiple: false });
    const asset = picked.canceled ? null : picked.assets[0];
    if (!asset) return;
    try {
      const text = await assetBlob(asset).text();
      setContent(text.slice(0, MAX_MANUAL_CHARS));
      if (!name) setName(asset.name.replace(/\.[^.]+$/, ""));
      setError(text.length > MAX_MANUAL_CHARS ? `${asset.name} pasa el límite: se cargaron los primeros ${MAX_MANUAL_CHARS.toLocaleString()} caracteres.` : null);
    } catch (cause) {
      setError(`No se pudo leer ${asset.name}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const created = await onCreate({ name: name.trim(), keywords: parseKeywords(keywords), content, theme: theme.id });
      if (!created.reloaded) {
        setError(created.detail ?? "Se guardó, pero host-rs no lo recargó.");
        setPendingId(created.id);
        return;
      }
      onDone(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo crear el módulo");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.form}>
      {error && (
        <T accessibilityRole="alert" style={styles.error}>
          {error}
        </T>
      )}
      <T style={styles.fieldLabel}>Nombre</T>
      <TextInput accessibilityLabel="Nombre del módulo" value={name} maxLength={60} onChangeText={setName} placeholder="mi-libreria" placeholderTextColor={colors.inkFaint} style={styles.field} />
      <T style={styles.fieldLabel}>Palabras clave</T>
      <T style={styles.detailText}>Separadas por coma. Si la pregunta nombra una, el chat usa el módulo.</T>
      <TextInput accessibilityLabel="Palabras clave" value={keywords} onChangeText={setKeywords} placeholder="milib, mi-lib" placeholderTextColor={colors.inkFaint} autoCapitalize="none" style={styles.field} />
      <View style={styles.manualHead}>
        <T style={styles.fieldLabel}>Manual</T>
        <TextButton label="Cargar archivo" onPress={() => void loadFile()} />
      </View>
      <TextInput
        accessibilityLabel="Manual del módulo"
        value={content}
        maxLength={MAX_MANUAL_CHARS}
        onChangeText={setContent}
        multiline
        textAlignVertical="top"
        placeholder="Lo que el modelo tiene que saber: comandos reales, valores por defecto, ejemplos."
        placeholderTextColor={colors.inkFaint}
        style={[styles.field, styles.manual]}
      />
      <T style={styles.tileSub}>≈ {Math.ceil(content.length / 4).toLocaleString()} tokens</T>
      <View style={styles.actions}>
        {/* Ya creado no se puede cancelar: queda «Listo» y el aviso a la vista. */}
        {!pendingId && <TextButton label="Cancelar" onPress={() => onDone(null)} />}
        {pendingId ? (
          <TextButton label="Listo" primary onPress={() => onDone(pendingId)} />
        ) : (
          <TextButton label={saving ? "Creando…" : "Crear módulo"} primary disabled={!newModuleReady(name, keywords, content) || saving} onPress={() => void submit()} />
        )}
      </View>
    </View>
  );
}

/** Vale para todos los grupos menos el de los agentes: va en la explicación de cada título. */
const HOW_IT_IS_USED = "Encendido, el chat lo usa cuando la pregunta lo nombra, en local y en la nube. Apagado, nunca.";

type ModulesView = { kind: "grid" } | { kind: "detail"; id: string } | { kind: "new"; theme: ModuleThemeId };

/**
 * Módulos del Cerebro (antes Personalizar), como el del escritorio desde el 28/11: los módulos en
 * grupos por tema (`moduleTheme`, del core), cada título con su «+» para crear uno ahí, y el
 * detalle o el formulario abiertos debajo de su grupo. Prender, apagar y crear se pueden desde el
 * teléfono: no ejecutan nada ni tocan claves (decisión de Lucas, 25/11).
 */
export function ModulosView() {
  const { kernel, error, toggle, create } = useKernel();
  const [view, setView] = useState<ModulesView>({ kind: "grid" });
  const modules = kernel?.modules ?? [];
  const selected = view.kind === "detail" ? (modules.find((module) => module.id === view.id) ?? null) : null;
  const addingTheme = view.kind === "new" ? (MODULE_THEMES.find((theme) => theme.id === view.theme) ?? null) : null;
  /** Los grupos plegados, mientras la app está abierta: con todos abiertos la lista es muy larga. */
  const [folded, setFolded] = useState(foldedThemes);
  const fold = (theme: string) => {
    foldedThemes = toggleTheme(foldedThemes, theme);
    setFolded(foldedThemes);
  };

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {error && <T style={styles.error}>{error}</T>}
        {!kernel && !error && <T style={styles.detailText}>Cargando los módulos…</T>}
        {kernel && modules.length === 0 && <T style={styles.detailText}>No hay módulos cargados.</T>}
        {MODULE_THEMES.map((theme) => {
          const inTheme = byLabel(modules.filter((module) => moduleTheme(module) === theme.id));
          // Un tema vacío no se dibuja.
          if (inTheme.length === 0) return null;
          const closed = folded.includes(theme.id);
          return (
            <View key={theme.id} accessibilityLabel={theme.label} style={styles.section}>
              <View style={styles.groupHead}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={closed ? `Mostrar ${theme.label}` : `Ocultar ${theme.label}`}
                  accessibilityState={{ expanded: !closed }}
                  hitSlop={8}
                  onPress={() => fold(theme.id)}
                  style={styles.fold}
                >
                  {closed ? (
                    <IconChevronRight size={14} color={colors.inkFaint} strokeWidth={2} />
                  ) : (
                    <IconChevronDown size={14} color={colors.inkFaint} strokeWidth={2} />
                  )}
                </Pressable>
                <View style={styles.flex}>
                  <GroupLabel
                    label={theme.label}
                    help={theme.creatable ? `${theme.what} ${HOW_IT_IS_USED}` : theme.what}
                    action={
                      theme.creatable && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Agregar un módulo a ${theme.label}`}
                          hitSlop={12}
                          onPress={() => setView({ kind: "new", theme: theme.id })}
                          style={({ pressed }) => [styles.add, pressed && { opacity: 0.6 }]}
                        >
                          <IconPlus size={15} color={colors.inkMuted} strokeWidth={1.8} />
                        </Pressable>
                      )
                    }
                  />
                </View>
                <T style={styles.count}>{powerCount(inTheme)}</T>
              </View>
              {!closed && (
                <View style={styles.grid}>
                  {inTheme.map((module) => (
                    <ModuleTile key={module.id} module={module} onOpen={() => setView({ kind: "detail", id: module.id })} onToggle={() => void toggle(module.id)} />
                  ))}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>

      {/* El detalle y el formulario, en su propia pantalla: abajo del grupo quedaban lejos de lo que se tocó. */}
      {selected && (
        <SlidePanel title={moduleLabel(selected)} onClosed={() => setView({ kind: "grid" })}>
          {() => (
            <ScrollView contentContainerStyle={styles.panel}>
              <ModuleDetail module={selected} onToggle={() => void toggle(selected.id)} />
            </ScrollView>
          )}
        </SlidePanel>
      )}
      {addingTheme && (
        <SlidePanel title={`Módulo nuevo en ${addingTheme.label}`} onClosed={() => setView({ kind: "grid" })}>
          {(close) => (
            <ScrollView contentContainerStyle={styles.panel} keyboardShouldPersistTaps="handled">
              <NewModuleForm
                theme={addingTheme}
                onCreate={create}
                // Creado, se abre su detalle; cancelado, la pantalla se va por donde vino.
                onDone={(id) => (id ? setView({ kind: "detail", id }) : close())}
              />
            </ScrollView>
          )}
        </SlidePanel>
      )}
    </>
  );
}

/** Los grupos plegados se recuerdan mientras la app está abierta. */
let foldedThemes: string[] = [];

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: 12, paddingBottom: 32, gap: 10 },
  section: { gap: 8, paddingBottom: 8 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4, minHeight: 36 },
  fold: { width: 24, height: 30, alignItems: "center", justifyContent: "center" },
  count: { fontSize: 11.5, color: colors.inkFaint, fontVariant: ["tabular-nums"] },
  panel: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 36 },
  add: { paddingHorizontal: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // Cada módulo es una baldosa suelta, como una tecla: sin grupo que la encierre.
  tile: { width: "48.6%", gap: 6, padding: 12, borderRadius: 12, backgroundColor: colors.raised },
  tilePress: { borderRadius: 12 },
  tileText: { gap: 6 },
  tileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 30 },
  tileName: { fontSize: 13.5, lineHeight: 18, color: colors.ink },
  tileSub: { fontSize: 11, color: colors.inkFaint },
  detailHead: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingBottom: 8 },
  detailTitle: { fontSize: 15, color: colors.ink, paddingBottom: 4 },
  detailText: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted },
  badges: { flexDirection: "row", gap: 6, paddingBottom: 6 },
  badge: { fontSize: 11, color: colors.inkSoft, backgroundColor: colors.keycap, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, overflow: "hidden" },
  detailRow: { paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge, gap: 2 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  detailRowTitle: { fontSize: 13.5, color: colors.ink },
  detailRowValue: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted },
  form: { gap: 6 },
  fieldLabel: { fontSize: 13.5, color: colors.ink, paddingTop: 8 },
  field: { backgroundColor: colors.field, borderRadius: radius.key, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, color: colors.ink, fontFamily: font.regular },
  manual: { minHeight: 160, fontSize: 12.5 },
  manualHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 4 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 8 },
  button: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.key, backgroundColor: colors.keycap },
  buttonPrimary: { backgroundColor: colors.ink },
  buttonText: { fontSize: 13.5, color: colors.ink },
  buttonTextPrimary: { color: colors.surface },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger },
});
