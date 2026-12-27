import { useRef, useState } from "react";
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewInstance,
  type ViewStyle,
} from "react-native";
import {
  effortLabel,
  modelOption,
  localModelName,
  modelRoute,
  type BotModelCatalog,
  type BotModelOption,
  type BotsModel,
  FREE_GROUP,
  RECENT_GROUP,
  sectionOf,
} from "@daimon/core";
import { IconCheck, IconChevronDown, IconCloud, IconDeviceLaptop, IconUsersGroup } from "@tabler/icons-react-native";

import { useRecentModels } from "../settings/recentModels";
import { colors, font, ICON_STROKE, radius } from "../theme";
import { ModelLogo, providerName } from "./ModelLogo";
import { pickerRows, pickerTap, searchBottom } from "./modelPickerRows";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SearchField } from "./SearchField";
import { T } from "./ui";

/** El modelo y el esfuerzo con que piensa un bot (o Mr. Bot Boss). */
export interface ModelChoice {
  model: string;
  effort: string;
}

const ROUTES: { value: BotsModel; label: string; Icon: typeof IconCloud }[] = [
  { value: "local", label: "Local", Icon: IconDeviceLaptop },
  { value: "cloud", label: "Nube", Icon: IconCloud },
];

/** Cómo se lee un modelo: el local por su nombre (Daimon-O), no por el alias del host. Como en el escritorio. */
function shownName(option: BotModelOption): string {
  return modelRoute(option.ref) === "local" ? localModelName(option.model) : (option.name ?? option.model);
}

/** Cuánto aire deja el desplegable contra el borde de la pantalla. */
const EDGE = 8;

/**
 * El alto fijo de la lista, como en el escritorio: un título y tres modelos; lo
 * demás desliza. Las filas tienen alto fijo para que la cuenta sea exacta.
 */
const SECTION_HEIGHT = 28;
const ROW_HEIGHT = 36;
const LIST_PADDING = 4;
const LIST_HEIGHT = LIST_PADDING * 2 + SECTION_HEIGHT + ROW_HEIGHT * 3;

/**
 * El selector de modelo de la caja del chat del escritorio, en el teléfono: el
 * modelo con su ícono y una flechita, y al lado el esfuerzo ("Alto"), los dos en
 * texto apagado y sin recuadro. Tocar el modelo abre Local/Nube y la lista; tocar
 * el esfuerzo abre la pista de "Más rápido" a "Más inteligente". Un modelo que no
 * razona no muestra esfuerzo. El desplegable del modelo lleva arriba un buscador
 * y la ruta en íconos, y al pie el esfuerzo plegado; en la barra de la charla
 * (`compact`) ése es el único lugar del esfuerzo.
 *
 * Cada elección se avisa enseguida con `onChange`: quien lo usa decide si la
 * guarda ya (la barra de la charla) o al tocar Guardar (la ficha).
 */
export function ModelPicker({
  value,
  catalog,
  onChange,
  label = "Modelo",
  onOpen,
  style,
  above = false,
  team,
}: {
  /** `null` mientras no se sabe (el host no contestó): no se puede tocar. */
  value: ModelChoice | null;
  catalog: BotModelCatalog | null;
  onChange: (next: ModelChoice) => void;
  label?: string;
  /** Al abrir: se releen los modelos (pudo sumarse una conexión en la PC). */
  onOpen?: () => void;
  style?: StyleProp<ViewStyle>;
  /** El desplegable sube en vez de bajar: al lado del micrófono, en la caja de escribir. */
  above?: boolean;
  /**
   * El Equipo (Arquitecto → Peón) como elección, debajo de los modelos: sólo en la caja de Código,
   * como el `ModelSelect` del editor. Elegido, manda sobre el modelo y no hay esfuerzo.
   */
  team?: { selected: boolean; onSelect: () => void };
}) {
  const [open, setOpen] = useState<"model" | "effort" | null>(null);
  const [anchor, setAnchor] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const [route, setRoute] = useState<BotsModel>("local");
  const [query, setQuery] = useState("");
  // El alto real del panel, para subirlo justo lo que hace falta al buscar.
  const panelHeight = useRef(0);
  const insets = useSafeAreaInsets();
  const { recents, refresh, remember } = useRecentModels();
  const row = useRef<ViewInstance | null>(null);
  const { width, height } = useWindowDimensions();
  const panelWidth = Math.min(288, width - EDGE * 2);

  const onTeam = Boolean(team?.selected);
  const selected = value && !onTeam ? modelOption(value.model, catalog) : null;
  const variants = selected?.variants ?? [];
  // El esfuerzo que de verdad aplica: uno que este modelo no tiene es Default (el host no lo manda).
  const effort = value && variants.includes(value.effort) ? value.effort : "";
  // Apagado a la vista mientras no cargó, pero tocable: el toque vuelve a pedir lo que falta.
  const notReady = pickerTap(value !== null, catalog) === "retry";
  // Un modelo que el catálogo ya no lista (se quitó la conexión) se muestra por su
  // nombre igual: el host lo sigue usando, y decir "Nube" escondería cuál es.
  const name = onTeam
    ? "Equipo"
    : (selected ? shownName(selected) : null) ??
    (value?.model.startsWith("connection:") ? value.model.slice(value.model.indexOf("/") + 1) : null) ??
    (value ? ROUTES.find((r) => r.value === modelRoute(value.model))?.label : "") ??
    "";

  const show = (which: "model" | "effort") => {
    const tap = pickerTap(value !== null, catalog);
    onOpen?.();
    if (tap === "retry") return;
    if (value) setRoute(modelRoute(value.model));
    setQuery("");
    refresh(selected?.ref);
    // El desplegable cuelga de la fila: alineado a su borde derecho (en la barra) o,
    // si así se saldría por la izquierda (en la ficha), a su borde izquierdo.
    row.current?.measureInWindow((x, y, w, h) => {
      const rightAligned = x + w - panelWidth;
      const left = rightAligned >= EDGE ? rightAligned : Math.min(Math.max(EDGE, x), width - EDGE - panelWidth);
      setAnchor(above ? { bottom: height - y + 4, left } : { top: y + h + 4, left });
      setOpen(which);
    });
  };

  // Se queda arriba hasta cerrarse: si volviera a bajar al esconderse el teclado, el modelo se correría del dedo.
  const raiseForKeyboard = () =>
    setAnchor((current) => {
      if (!current) return current;
      const bottom = current.bottom ?? height - (current.top ?? 0) - panelHeight.current;
      return { left: current.left, bottom: searchBottom(height, panelHeight.current, bottom, insets.top + EDGE) };
    });

  // Con el teclado abierto, tocar afuera lo esconde; recién el toque siguiente cierra el desplegable.
  const tapOutside = () => {
    if (Keyboard.isVisible()) Keyboard.dismiss();
    else setOpen(null);
  };

  const pick = (option: BotModelOption) => {
    if (!value) return;
    // Un esfuerzo que el modelo nuevo no tiene vuelve a Default.
    const kept = option.variants.includes(value.effort) ? value.effort : "";
    // El que se deja también se venía usando: queda segundo, no abajo.
    remember(selected ? [selected.ref, option.ref] : [option.ref]);
    onChange({ model: option.ref, effort: kept });
    // El esfuerzo ya no va acá: elegir cierra, y el esfuerzo se toca al lado del modelo.
    setOpen(null);
  };

  const { recent, options, showTeam } = pickerRows(
    catalog,
    route,
    query,
    (option) => `${option.model} ${shownName(option)} ${option.provider ?? ""} ${providerName(option.provider ?? "")}`,
    Boolean(team),
    recents,
  );
  const rows = [
    ...recent.map((option) => ({ option, group: RECENT_GROUP as string | null })),
    ...options.map((option) => ({ option, group: sectionOf(option) })),
  ];

  return (
    <View ref={row} style={[styles.row, style, notReady && { opacity: 0.4 }]} collapsable={false}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${name}`}
        onPress={() => show("model")}
        hitSlop={{ top: 8, bottom: 8 }}
        style={({ pressed }) => [styles.trigger, styles.modelTrigger, pressed && styles.pressed]}
      >
        {/* El logo del modelo, como en el escritorio: el monitor para Daimon-O, el del proveedor si es de la nube. */}
        {onTeam ? (
          <IconUsersGroup size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        ) : (
          selected && <ModelLogo provider={selected.provider} size={14} />
        )}
        <T numberOfLines={1} style={styles.triggerText}>
          {name}
        </T>
        <IconChevronDown size={12} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      </Pressable>
      {value && variants.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Esfuerzo: ${effortLabel(effort)}`}
          onPress={() => show("effort")}
          hitSlop={{ top: 8, bottom: 8 }}
          style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}
        >
          <T numberOfLines={1} style={[styles.triggerText, { color: colors.inkFaint }]}>
            {effortLabel(effort)}
          </T>
        </Pressable>
      )}

      <Modal visible={open !== null} transparent animationType="fade" onRequestClose={() => setOpen(null)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={tapOutside} accessibilityLabel="Cerrar" />
        {anchor && value && (
          <View
            onLayout={(event) => {
              panelHeight.current = event.nativeEvent.layout.height;
            }}
            style={[styles.panel, { top: anchor.top, bottom: anchor.bottom, left: anchor.left, width: panelWidth }]}
          >
            {open === "model" ? (
              <>
                {/* Arriba la lista, con el logo de cada modelo y un título por proveedor. Alto fijo: al
                    cambiar de pestaña nada salta, y si Local tiene uno solo queda el hueco. */}
                <View style={{ height: LIST_HEIGHT }}>
                  {rows.length === 0 ? (
                    <T style={styles.empty}>
                      {query.trim()
                        ? "Ningún modelo se llama así."
                        : route === "local"
                          ? "No hay un modelo local."
                          : "Todavía no hay modelos en la nube. Se agregan desde Daimon en la PC."}
                    </T>
                  ) : (
                    <ScrollView contentContainerStyle={{ padding: LIST_PADDING }} keyboardShouldPersistTaps="handled">
                      {rows.map(({ option, group }, index) => {
                        const checked = selected?.ref === option.ref;
                        const previous = rows[index - 1];
                        const section = !previous || group !== previous.group ? group : null;
                        return (
                          <View key={option.ref}>
                            {section && <T numberOfLines={1} style={[styles.section, section === FREE_GROUP && styles.sectionFree]}>{section === FREE_GROUP || section === RECENT_GROUP ? section : providerName(section)}</T>}
                            <Pressable
                              accessibilityRole="radio"
                              accessibilityState={{ checked }}
                              onPress={() => pick(option)}
                              style={({ pressed }) => [styles.option, (pressed || checked) && styles.optionOn]}
                            >
                              <ModelLogo provider={option.provider} size={15} />
                              <View style={styles.optionName}>
                                <T numberOfLines={1} style={[styles.recentText, checked && { color: colors.ink }]}>
                                  {shownName(option)}
                                </T>
                                {/* Fuera de su título, un gratis sigue avisando qué se paga con él. */}
                                {group === RECENT_GROUP && option.free && (
                                  <T numberOfLines={1} style={styles.free}>
                                    {FREE_GROUP}
                                  </T>
                                )}
                              </View>
                              {checked && <IconCheck size={15} color={colors.ink} strokeWidth={ICON_STROKE} />}
                            </Pressable>
                          </View>
                        );
                      })}
                    </ScrollView>
                  )}
                </View>

                {/* El Equipo, fijo debajo de la lista y fuera del desplazamiento: se elige sin buscarlo. */}
                {showTeam && team && (
                  <View style={styles.pinned}>
                    <Pressable
                      accessibilityRole="radio"
                      accessibilityState={{ checked: onTeam }}
                      onPress={() => {
                        team.onSelect();
                        setOpen(null);
                      }}
                      style={({ pressed }) => [styles.option, (pressed || onTeam) && styles.optionOn]}
                    >
                      <IconUsersGroup size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                      <T numberOfLines={1} style={[styles.optionText, onTeam && { color: colors.ink }]}>
                        Equipo
                      </T>
                      {onTeam && <IconCheck size={15} color={colors.ink} strokeWidth={ICON_STROKE} />}
                    </Pressable>
                  </View>
                )}

                {/* Al pie, sólidos y sin borde: el buscador y la ruta al lado. */}
                <View style={styles.foot}>
                  <SearchField value={query} onChange={setQuery} label="Buscar modelo" onFocus={raiseForKeyboard} style={styles.search} />
                  <View style={styles.segmented} accessibilityRole="radiogroup" accessibilityLabel="Ruta">
                    {ROUTES.map(({ value: option, label: text, Icon }) => {
                      const on = route === option;
                      return (
                        <Pressable
                          key={option}
                          accessibilityRole="radio"
                          accessibilityLabel={text}
                          accessibilityState={{ checked: on }}
                          // Sólo muestra: el modelo cambia al elegirlo, como en el escritorio.
                          onPress={() => setRoute(option)}
                          style={[styles.segment, on && styles.segmentOn]}
                        >
                          <Icon size={15} color={on ? colors.ink : colors.inkFaint} strokeWidth={ICON_STROKE} />
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </>
            ) : (
              <EffortTrack
                stops={["", ...variants]}
                value={value.effort}
                onChange={(effort) => onChange({ model: value.model, effort })}
              />
            )}
          </View>
        )}
      </Modal>
    </View>
  );
}

/** "Esfuerzo Alto" y la pista de puntos, de "Más rápido" a "Más inteligente", como en el escritorio. */
function EffortTrack({
  stops,
  value,
  onChange,
  bare = false,
}: {
  stops: string[];
  value: string;
  onChange: (effort: string) => void;
  /** Sin el título: debajo de la fila plegable, que ya dice "Esfuerzo Alto". */
  bare?: boolean;
}) {
  const [trackWidth, setTrackWidth] = useState(0);
  // Un esfuerzo que este modelo no tiene es como Default: el host tampoco lo manda.
  const index = Math.max(0, stops.indexOf(value));
  const shown = stops[index] ?? "";
  const last = stops.length - 1;
  const at = (i: number): `${number}%` => `${(i / last) * 100}%`;
  return (
    <View
      style={bare ? { paddingHorizontal: 14, paddingBottom: 14 } : { padding: 14 }}
      accessibilityRole="adjustable"
      accessibilityLabel="Esfuerzo"
      accessibilityValue={{ text: effortLabel(shown) }}
    >
      {!bare && (
        <T style={{ fontSize: 14 }}>
          <T style={{ color: colors.inkFaint }}>Esfuerzo </T>
          <T weight="medium">{effortLabel(shown)}</T>
        </T>
      )}
      <View style={[styles.trackLabels, bare && { marginTop: 2 }]}>
        <T style={styles.trackLabel}>Más rápido</T>
        <T style={styles.trackLabel}>Más inteligente</T>
      </View>
      <View style={styles.trackWell}>
        <View style={styles.track} onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}>
          <View style={styles.trackBase} />
          {/* Se llena desde el margen izquierdo hasta el borde derecho de la perilla. */}
          <View style={[styles.trackFill, { width: BLEED + (index / last) * trackWidth + KNOB / 2 }]} />
          {stops.map((stop, i) => (
            <Pressable
              key={stop || "default"}
              accessibilityRole="button"
              accessibilityLabel={effortLabel(stop)}
              onPress={() => onChange(stop)}
              hitSlop={8}
              style={[styles.stop, { left: at(i) }]}
            >
              <View style={[styles.dot, { backgroundColor: i <= index ? "rgba(26,25,23,0.7)" : colors.inkFaint }]} />
            </Pressable>
          ))}
          <View pointerEvents="none" style={[styles.knob, { left: at(index) }]} />
        </View>
      </View>
    </View>
  );
}

const KNOB = 14;
const BLEED = 8;

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", flexShrink: 1, minWidth: 0 },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 5,
    paddingVertical: 5,
    borderRadius: radius.key - 4,
  },
  modelTrigger: { flexShrink: 1, minWidth: 0 },
  pressed: { backgroundColor: colors.field },
  triggerText: { flexShrink: 1, fontSize: 12.5, color: colors.inkMuted },
  // Sin borde: lo marca el color, sólido, como los desplegables del escritorio.
  panel: {
    position: "absolute",
    borderRadius: radius.card,
    backgroundColor: colors.raised,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 12,
  },
  foot: { flexDirection: "row", alignItems: "center", gap: 6, padding: 6, backgroundColor: colors.surface },
  search: { flex: 1, minWidth: 0 },
  // Local / Nube como el `Segmented` del escritorio: el elegido, relleno sólido; sin bordes.
  segmented: { flexDirection: "row", padding: 2, gap: 2, borderRadius: radius.key, backgroundColor: colors.field },
  // Sólo el ícono; el nombre lo lee el lector de pantalla.
  segment: { width: 34, height: 30, alignItems: "center", justifyContent: "center", borderRadius: radius.key - 2 },
  segmentOn: { backgroundColor: colors.keycap },
  empty: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted, padding: 12 },
  section: {
    height: SECTION_HEIGHT,
    fontSize: 11,
    lineHeight: 16,
    color: colors.inkFaint,
    textTransform: "uppercase",
    letterSpacing: 1,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 4,
  },
  // Es una frase: en mayúsculas no entraba en un renglón y se pisaba con el primer modelo.
  sectionFree: { textTransform: "none", letterSpacing: 0 },
  option: { flexDirection: "row", alignItems: "center", gap: 8, height: ROW_HEIGHT, paddingHorizontal: 10, borderRadius: radius.key - 3 },
  // El Equipo, separado de la lista por una línea, como en el desplegable del escritorio.
  pinned: { padding: LIST_PADDING, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge },
  optionOn: { backgroundColor: colors.keycap },
  optionName: { flex: 1, minWidth: 0 },
  recentText: { fontSize: 13, color: colors.inkSoft },
  free: { fontSize: 10, lineHeight: 12, color: colors.inkFaint },
  optionText: { flex: 1, fontSize: 13, color: colors.inkSoft },
  trackLabels: { flexDirection: "row", justifyContent: "space-between", marginTop: 14 },
  trackLabel: { fontSize: 12, color: colors.inkFaint },
  trackWell: { marginTop: 8, borderRadius: radius.key, backgroundColor: colors.field, paddingHorizontal: 20, paddingVertical: 12 },
  track: { height: 20 },
  trackBase: { position: "absolute", top: 0, bottom: 0, left: -BLEED, right: -BLEED, borderRadius: 6, backgroundColor: colors.edge },
  trackFill: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: -BLEED,
    borderRadius: 6,
    backgroundColor: colors.accent,
  },
  stop: { position: "absolute", top: -2, width: 24, height: 24, marginLeft: -12, alignItems: "center", justifyContent: "center" },
  dot: { width: 4, height: 4, borderRadius: 2 },
  knob: { position: "absolute", top: 0, width: KNOB, height: 20, marginLeft: -KNOB / 2, borderRadius: 6, backgroundColor: colors.ink },
});
