import { useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import {
  COMPANION_ACT_LEVEL_OPTIONS,
  COMPANION_REPLY_OPTIONS,
  formatMinutes,
  MAX_PROFILE_ENTRY_CHARS,
  parseTypedNumber,
  PERSONALITY_PRESETS,
  PROACTIVE_MAX_INTERVAL_MINUTES,
  PROACTIVE_MAX_TTL_SECONDS,
  PROACTIVE_MIN_INTERVAL_MINUTES,
  PROACTIVE_MIN_TTL_SECONDS,
  PROACTIVE_TTL_STEP_SECONDS,
  PROFILE_FIELDS,
  screenAbsoluteHue,
  swatchColor,
  THEME_OPTIONS,
  UI_COLOR_PRESETS,
  stepMinutes,
  WEEK_DAYS,
  type DayHours,
  type SharedSettings,
} from "@daimon/core";
import { IconLock, IconLockOpen, IconMinus, IconPlus } from "@tabler/icons-react-native";

import { EYE_STYLES, SHELL_COLORS } from "../bots/monitors";
import { HelpButton, HelpText, HelpTitle } from "../components/HelpHint";
import { Switch } from "../components/Switch";
import { MonitorAvatar, T } from "../components/ui";
import { colors, font, ICON_STROKE, radius } from "../theme";

type Update = (changes: Partial<SharedSettings>) => void;

/** Un grupo de filas; `help` es lo que explica el grupo entero, detrás de su «?». */
export function Group({ label, help, children }: { label?: string; help?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.group}>
      {label ? (
        <View style={styles.groupHead}>
          <T style={styles.groupLabel}>{label.toUpperCase()}</T>
          {help ? <HelpButton label={label} open={open} onPress={() => setOpen((value) => !value)} /> : null}
        </View>
      ) : null}
      {open && help ? <HelpText>{help}</HelpText> : null}
      <View style={styles.rows}>{children}</View>
    </View>
  );
}

/**
 * Una fila. `help` explica qué es (va detrás del «?», como en el escritorio); `description` es un
 * dato que se ve siempre (la cuenta, un estado, un error).
 */
export function Row({ title, help, description, children }: { title: string; help?: string; description?: string; children?: ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.flex}>
        <HelpTitle title={title} help={help} style={styles.rowTitle} />
        {description ? <T style={styles.rowDescription}>{description}</T> : null}
      </View>
      {children}
    </View>
  );
}

function Toggle({ value, onChange, label }: { value: boolean; onChange: (value: boolean) => void; label: string }) {
  return <Switch value={value} onChange={onChange} label={label} />;
}

function RadioRow({ label, description, selected, onSelect }: { label: string; description?: string; selected: boolean; onSelect: () => void }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={onSelect} style={styles.row}>
      <View style={[styles.radio, selected && styles.radioOn]}>{selected && <View style={styles.radioDot} />}</View>
      <View style={styles.flex}>
        <T style={styles.rowTitle}>{label}</T>
        {description ? <T style={styles.rowDescription}>{description}</T> : null}
      </View>
    </Pressable>
  );
}

/** El número de un contador que se toca y se escribe (el `StepperEdit` del escritorio). */
type StepperEdit = { value: number; label: string; onChange: (value: number) => void };

/**
 * El `Stepper` del escritorio: menos, el valor y más. El valor del medio también se toca y se
 * escribe: se guarda al cerrar el teclado o al salir del campo.
 */
function Stepper({ value, onDecrease, onIncrease, decreaseLabel, increaseLabel, edit }: { value: string; onDecrease: () => void; onIncrease: () => void; decreaseLabel: string; increaseLabel: string; edit: StepperEdit }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = draft === null ? null : parseTypedNumber(draft);
    setDraft(null);
    if (typed !== null && typed !== edit.value) edit.onChange(typed);
  };
  return (
    <View style={styles.stepper}>
      <Pressable accessibilityRole="button" accessibilityLabel={decreaseLabel} hitSlop={6} onPress={onDecrease} style={styles.stepKey}>
        <IconMinus size={14} color={colors.inkSoft} strokeWidth={ICON_STROKE} />
      </Pressable>
      <TextInput
        accessibilityLabel={edit.label}
        value={draft ?? value}
        // Al tocarlo queda vacío, con el valor de guía: lo que se escribe reemplaza (elegir el texto
        // al enfocar no anda igual en todos lados, y en la web lo escrito se sumaba al final).
        onFocus={() => setDraft("")}
        placeholder={draft === null ? undefined : String(edit.value)}
        placeholderTextColor={colors.inkFaint}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
        keyboardType="number-pad"
        returnKeyType="done"
        maxLength={6}
        style={[styles.stepValue, styles.stepInput, draft !== null && styles.stepInputOn]}
      />
      <Pressable accessibilityRole="button" accessibilityLabel={increaseLabel} hitSlop={6} onPress={onIncrease} style={styles.stepKey}>
        <IconPlus size={14} color={colors.inkSoft} strokeWidth={ICON_STROKE} />
      </Pressable>
    </View>
  );
}

/** Un texto que se guarda al terminar de escribirlo, no con cada letra. */
function SavedInput({ value, onSave, multiline = false, maxLength, placeholder, label }: { value: string; onSave: (value: string) => void; multiline?: boolean; maxLength?: number; placeholder?: string; label: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <TextInput
      value={draft}
      onChangeText={setDraft}
      onEndEditing={() => draft !== value && onSave(draft)}
      onBlur={() => draft !== value && onSave(draft)}
      multiline={multiline}
      maxLength={maxLength}
      placeholder={placeholder}
      placeholderTextColor={colors.inkFaint}
      accessibilityLabel={label}
      style={[styles.input, multiline && styles.inputMulti]}
    />
  );
}

/** Paso 1, Tu compañero: identidad y aspecto. */
export function CompanionStep({ settings, update }: { settings: SharedSettings; update: Update }) {
  const preset = PERSONALITY_PRESETS.find((item) => item.personality === settings.daimonPersonality);
  return (
    <>
      <Group label="Identidad">
        <Row title="Nombre" />
        <SavedInput label="Nombre" value={settings.daimonName} maxLength={40} placeholder="Daimon" onSave={(daimonName) => update({ daimonName: daimonName.trim() || "Daimon" })} />
        <Row title="Personalidad" help="Elegí una lista o escribí la tuya." />
        <View style={styles.chips}>
          {PERSONALITY_PRESETS.map((item) => (
            <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ checked: preset?.id === item.id }} onPress={() => update({ daimonPersonality: item.personality })} style={[styles.chip, preset?.id === item.id && styles.chipOn]}>
              <T style={[styles.chipText, preset?.id === item.id && styles.chipTextOn]}>{item.label}</T>
            </Pressable>
          ))}
        </View>
        <SavedInput label="Personalidad" multiline value={settings.daimonPersonality} maxLength={400} onSave={(daimonPersonality) => daimonPersonality.trim() && update({ daimonPersonality })} />
      </Group>
      <Group label="Aspecto" help="El tamaño de letra y la vista previa de la voz son de cada pantalla: se eligen en la PC.">
        <Row title="Personaje" help="Los ojos y su color: el monitor, la pantallita del chat, la voz y el logo de la barra." />
        <View style={styles.looks}>
          {EYE_STYLES.map((style) => (
            <Pressable key={style.id} accessibilityRole="radio" accessibilityLabel={style.label} accessibilityState={{ checked: settings.eyeStyle === style.id }} onPress={() => update({ eyeStyle: style.id })} style={[styles.look, settings.eyeStyle === style.id && styles.chipOn]}>
              <MonitorAvatar eyeStyle={style.id} shellColor={settings.shellColor} size={52} />
              <T style={[styles.chipText, settings.eyeStyle === style.id && styles.chipTextOn]}>{style.label}</T>
            </Pressable>
          ))}
        </View>
        <Row title="Carcasa" help="El color del monitor en todos lados: el chat, la voz, la pantallita y el logo de la barra." />
        <View style={styles.chips}>
          {SHELL_COLORS.map((shell) => (
            <Pressable key={shell.id} accessibilityRole="radio" accessibilityLabel={shell.label} accessibilityState={{ checked: settings.shellColor === shell.id }} onPress={() => update({ shellColor: shell.id })} style={[styles.swatchRing, settings.shellColor === shell.id && styles.swatchRingOn]}>
              <View style={[styles.swatch, { backgroundColor: shell.swatch }]} />
            </Pressable>
          ))}
        </View>
      </Group>
    </>
  );
}

/** Paso 2, Vos: la ficha con sus candados y la voz privada. */
export function YouStep({ settings, update, account, phoneName, onPhoneName }: { settings: SharedSettings; update: Update; account: { name: string; email: string } | null; phoneName: string; onPhoneName: (name: string) => void }) {
  return (
    <>
      <Group label="Cuenta">
        <Row title={account?.name ?? "Sin cuenta en la PC"} description={account?.email} />
        <Row title="Tu nombre en este teléfono" help="Lo que muestra el panel si la PC no tiene cuenta." />
        <SavedInput label="Tu nombre en este teléfono" value={phoneName} maxLength={40} placeholder="Cómo te llamás" onSave={onPhoneName} />
      </Group>
      <Group label="Tu ficha" help="Lo que Daimon sabe de vos. Con candado, sólo llega a un modelo de tu PC; sin candado, acompaña cada charla. «Que Daimon me pregunte» (la entrevista) se hace en la PC.">
        {PROFILE_FIELDS.map((field) => {
          const entry = settings.profile.entries[field.id];
          const setEntry = (changes: Partial<typeof entry>) =>
            update({ profile: { ...settings.profile, entries: { ...settings.profile.entries, [field.id]: { ...entry, ...changes } } } });
          return (
            <View key={field.id} style={styles.entry}>
              <View style={styles.entryHead}>
                <T style={[styles.rowTitle, styles.flex]}>{field.label}</T>
                <Pressable accessibilityRole="switch" accessibilityLabel={`Candado de «${field.label}»`} accessibilityState={{ checked: entry.locked }} hitSlop={8} onPress={() => setEntry({ locked: !entry.locked })}>
                  {entry.locked ? <IconLock size={17} color={colors.accent} strokeWidth={ICON_STROKE} /> : <IconLockOpen size={17} color={colors.inkFaint} strokeWidth={ICON_STROKE} />}
                </Pressable>
              </View>
              <SavedInput label={field.label} multiline value={entry.text} maxLength={MAX_PROFILE_ENTRY_CHARS} onSave={(text) => setEntry({ text })} />
            </View>
          );
        })}
      </Group>
      <Group label="Voz privada">
        <Row title="Que las diga la voz de nube" help="Las respuestas armadas con datos con candado las dice la voz de nube. Apagado, las dice la voz de tu PC.">
          <Toggle value={settings.cloudVoiceSpeaksPrivate} onChange={(cloudVoiceSpeaksPrivate) => update({ cloudVoiceSpeaksPrivate })} label="Que las diga la voz de nube" />
        </Row>
      </Group>
    </>
  );
}

/** Paso 3, Cómo te habla. */
export function TalkStep({ settings, update }: { settings: SharedSettings; update: Update }) {
  return (
    <>
      <Group label="Cómo te contesta" help="Interrumpirlo mientras habla, la ayuda, los atajos, la caché de audio y el radar se eligen en la PC.">
        {COMPANION_REPLY_OPTIONS.map((option) => (
          <RadioRow key={option.value} label={option.label} selected={settings.companionReply === option.value} onSelect={() => update({ companionReply: option.value })} />
        ))}
      </Group>
      <Group label="Que arregle lo que le señalás">
        <Row title="Que use el mouse y el teclado" help="Esto, y cuánto pregunta antes, se elige en la PC: la primera vez el sistema pide permiso ahí." description={settings.companionHands ? `Prendido · ${COMPANION_ACT_LEVEL_OPTIONS.find((o) => o.value === settings.companionActLevel)?.label ?? ""}` : "Apagado"} />
      </Group>
    </>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function HourKey({ value, onChange, label }: { value: number | null; onChange: (value: number | null) => void; label: string }) {
  // Toca para avanzar la hora; mantener apretado la borra.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value === null ? "sin marcar" : `${value} h`}`}
      onPress={() => onChange(value === null ? 9 : HOURS[(value + 1) % 24]!)}
      onLongPress={() => onChange(null)}
      style={styles.hourKey}
    >
      <T style={styles.hourText}>{value === null ? "—" : `${value}`}</T>
    </Pressable>
  );
}

/** Paso 4, Proactividad: pensamientos, el horario de cada día y el silencio. */
export function OwnStep({ settings, update }: { settings: SharedSettings; update: Update }) {
  const idle = Math.round(settings.proactiveInterval / 60);
  const ttl = settings.proactiveNotificationTtl;
  const clampTtl = (value: number) => Math.min(PROACTIVE_MAX_TTL_SECONDS, Math.max(PROACTIVE_MIN_TTL_SECONDS, value));
  const setDay = (id: (typeof WEEK_DAYS)[number]["id"], changes: Partial<DayHours>) =>
    update({ profile: { ...settings.profile, week: { ...settings.profile.week, [id]: { ...settings.profile.week[id], ...changes } } } });
  return (
    <>
      <Group>
        <Row title="Pensamientos proactivos" help="Daimon hablará de forma espontánea tras inactividad. Las ideas por su cuenta (mirar la pantalla), las tareas pendientes y el permiso para cambiar archivos se eligen en la PC.">
          <Toggle value={settings.proactiveEnabled} onChange={(proactiveEnabled) => update({ proactiveEnabled })} label="Activar pensamientos proactivos" />
        </Row>
        {settings.proactiveEnabled && (
          <>
            <Row title="Tiempo de inactividad" help={`Entre ${PROACTIVE_MIN_INTERVAL_MINUTES} minutos y ${formatMinutes(PROACTIVE_MAX_INTERVAL_MINUTES)}.`}>
              <Stepper
                value={formatMinutes(idle)}
                decreaseLabel="Menos tiempo"
                increaseLabel="Más tiempo"
                onDecrease={() => update({ proactiveInterval: stepMinutes(idle, -1, PROACTIVE_MIN_INTERVAL_MINUTES, PROACTIVE_MAX_INTERVAL_MINUTES) * 60 })}
                onIncrease={() => update({ proactiveInterval: stepMinutes(idle, 1, PROACTIVE_MIN_INTERVAL_MINUTES, PROACTIVE_MAX_INTERVAL_MINUTES) * 60 })}
                edit={{
                  value: idle,
                  label: "Tiempo de inactividad, en minutos",
                  onChange: (minutes) => update({ proactiveInterval: Math.min(PROACTIVE_MAX_INTERVAL_MINUTES, Math.max(PROACTIVE_MIN_INTERVAL_MINUTES, minutes)) * 60 }),
                }}
              />
            </Row>
            <Row title="Duración de la pregunta en la pantallita" help="Si no contestás, desaparece sola.">
              <Stepper
                value={`${ttl}s`}
                decreaseLabel="Reducir duración de la pregunta"
                increaseLabel="Aumentar duración de la pregunta"
                onDecrease={() => update({ proactiveNotificationTtl: clampTtl(ttl - PROACTIVE_TTL_STEP_SECONDS) })}
                onIncrease={() => update({ proactiveNotificationTtl: clampTtl(ttl + PROACTIVE_TTL_STEP_SECONDS) })}
                edit={{ value: ttl, label: "Duración de la pregunta, en segundos", onChange: (seconds) => update({ proactiveNotificationTtl: clampTtl(seconds) }) }}
              />
            </Row>
          </>
        )}
      </Group>
      <Group label="Tu semana" help="Cuándo trabajás y cuándo no querés que te hable. Tocá una hora para avanzarla; mantenela apretada para borrarla.">
        <View style={styles.weekHead}>
          <T style={[styles.weekDay, styles.weekLabel]} />
          <T style={styles.weekCol}>Trabajo</T>
          <T style={styles.weekCol}>Silencio</T>
        </View>
        {WEEK_DAYS.map((day) => {
          const hours = settings.profile.week[day.id];
          return (
            <View key={day.id} style={styles.weekRow}>
              <T style={styles.weekDay}>{day.label}</T>
              <View style={styles.weekPair}>
                <HourKey label={`${day.label}, trabajo desde`} value={hours.workFrom} onChange={(workFrom) => setDay(day.id, { workFrom })} />
                <HourKey label={`${day.label}, trabajo hasta`} value={hours.workTo} onChange={(workTo) => setDay(day.id, { workTo })} />
              </View>
              <View style={styles.weekPair}>
                <HourKey label={`${day.label}, silencio desde`} value={hours.quietFrom} onChange={(quietFrom) => setDay(day.id, { quietFrom })} />
                <HourKey label={`${day.label}, silencio hasta`} value={hours.quietTo} onChange={(quietTo) => setDay(day.id, { quietTo })} />
              </View>
            </View>
          );
        })}
      </Group>
    </>
  );
}

/** Los colores que se ofrecen para la interfaz: blanco y negro, o los del escritorio (`UI_COLOR_PRESETS`). */
const HUES: (number | null)[] = [null, ...UI_COLOR_PRESETS.map((preset) => preset.rotation)];

/** Paso 5, La app: el tema y el color de la interfaz, los mismos en la PC y en el teléfono (la fuente es de cada pantalla). */
export function AppStep({ settings, update, children }: { settings: SharedSettings; update: Update; children?: ReactNode }) {
  return (
    <>
      <Group label="Tema" help="El mismo en la PC y en el teléfono. Al cambiarlo, la app del teléfono se vuelve a abrir con los colores nuevos.">
        <RadioRow label="Automático" description="Oscuro de noche y claro de día, con la franja de «Tu semana»." selected={settings.editorTheme === "auto"} onSelect={() => update({ editorTheme: "auto" })} />
        {THEME_OPTIONS.map((option) => (
          <RadioRow key={option.id} label={option.label} selected={settings.editorTheme === option.id} onSelect={() => update({ editorTheme: option.id })} />
        ))}
      </Group>
      <Group label="Apariencia" help="La fuente es de cada pantalla: se elige en la PC.">
        <Row title="Color de la interfaz" help="Blanco y negro, o un color que tiñe la interfaz, en la PC y acá." />
        <View style={styles.chips}>
          {/* Uno afinado en la PC con el deslizador también se muestra, elegido. */}
          {(HUES.includes(settings.uiHue) ? HUES : [...HUES, settings.uiHue]).map((hue) => {
            const on = settings.uiHue === hue;
            return (
              <Pressable key={String(hue)} accessibilityRole="radio" accessibilityLabel={hue === null ? "Blanco y negro" : (UI_COLOR_PRESETS.find((preset) => preset.rotation === hue)?.label ?? "El elegido en la PC")} accessibilityState={{ checked: on }} onPress={() => update({ uiHue: hue })} style={[styles.swatchRing, on && styles.swatchRingOn]}>
                <View style={[styles.swatch, { backgroundColor: hue === null ? "#8a8780" : swatchColor(screenAbsoluteHue(hue)) }]} />
              </Pressable>
            );
          })}
        </View>
      </Group>
      {children}
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  group: { marginTop: 18 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  groupLabel: { fontSize: 11, color: colors.inkFaint, letterSpacing: 1 },
  // Filas separadas por una línea, sin tarjeta: como los grupos del escritorio.
  rows: { gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  rowTitle: { fontSize: 14.5, color: colors.ink },
  rowDescription: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted, marginTop: 2 },
  input: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    // La caja del escritorio (`border border-edge bg-field rounded-lg`): el fondo apenas más hondo y un borde fino.
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 14.5,
    marginVertical: 4,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  inputMulti: { minHeight: 80, textAlignVertical: "top" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.key, backgroundColor: colors.field },
  chipOn: { backgroundColor: colors.keycap },
  chipText: { fontSize: 13, color: colors.inkMuted },
  chipTextOn: { color: colors.keycapInk },
  looks: { flexDirection: "row", gap: 10, paddingVertical: 6 },
  look: { alignItems: "center", gap: 4, padding: 8, borderRadius: 12, backgroundColor: colors.field },
  swatchRing: { padding: 3, borderRadius: 999, borderWidth: 2, borderColor: "transparent" },
  swatchRingOn: { borderColor: colors.ink },
  swatch: { width: 26, height: 26, borderRadius: 13 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: colors.inkFaint, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: colors.ink },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ink },
  stepper: { flexDirection: "row", alignItems: "center", backgroundColor: colors.field, borderRadius: radius.key },
  stepKey: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  // Ancho fijo: en la web un campo sin ancho ocupa ~200 px y aplastaba el título en cuatro renglones.
  stepValue: { width: 84, textAlign: "center", fontSize: 13, color: colors.ink },
  stepInput: {
    height: 32,
    paddingVertical: 0,
    paddingHorizontal: 4,
    fontFamily: font.regular,
    fontVariant: ["tabular-nums"],
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  // Mientras se escribe, el número se ve como un campo (el `focus:bg-field` del escritorio).
  stepInputOn: { backgroundColor: colors.keycap, borderRadius: 6 },
  entry: { paddingVertical: 6 },
  entryHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  weekHead: { flexDirection: "row", alignItems: "center", marginTop: 8 },
  weekRow: { flexDirection: "row", alignItems: "center", paddingVertical: 4 },
  weekDay: { width: 86, fontSize: 13, color: colors.inkSoft },
  weekLabel: { color: "transparent" },
  weekCol: { flex: 1, fontSize: 11, color: colors.inkFaint, textAlign: "center" },
  weekPair: { flex: 1, flexDirection: "row", justifyContent: "center", gap: 6 },
  hourKey: { minWidth: 38, paddingVertical: 6, borderRadius: radius.key, backgroundColor: colors.field, alignItems: "center" },
  hourText: { fontSize: 13, color: colors.ink, fontVariant: ["tabular-nums"] },
});
