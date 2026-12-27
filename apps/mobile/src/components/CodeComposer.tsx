import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewInstance } from "react-native";
import {
  CODE_RUN_MODES,
  CONNECTORS,
  type BotModelCatalog,
  type CodeChoice,
  type CodeModelCatalog,
  type CodeRunMode,
  type ConnectorId,
} from "@daimon/core";
import {
  IconArrowUp,
  IconAt,
  IconCheck,
  IconChevronDown,
  IconFolder,
  IconPaperclip,
  IconSlash,
  IconX,
} from "@tabler/icons-react-native";

import type { DictationStage } from "../bots/useDictation";
import type { AttachmentSource } from "../code/pickAttachment";
import { colors, ICON_STROKE, radius } from "../theme";
import { AttachButton, Composer, MicKey, StopKey } from "./Composer";
import { ConnectorIcon } from "./BrandIcons";
import { ModelPicker } from "./ModelPicker";
import { usePressScale, useRowIn } from "./motion";
import { T } from "./ui";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Un adjunto ya subido (o subiéndose) para el pedido. */
export interface CodeAttachmentChip {
  key: string;
  name: string;
  /** Mientras sube todavía no tiene id: no se puede mandar. */
  id: string | null;
}


/**
 * La caja de Código del teléfono: la del editor del escritorio (`AgentPrompt`) a tamaño de dedo
 *. Arriba el texto; abajo el `+` (adjuntar, @ contexto, / módulo y los complementos),
 * el micrófono y la flecha redonda, que mientras trabaja pasa a ser el cuadrado de detener. Afuera,
 * debajo: la carpeta de la sesión a la izquierda y, a la derecha, el modo y el modelo (o el Equipo).
 */
export function CodeComposer({
  draft,
  onDraftChange,
  onSubmit,
  canSend,
  working,
  onStop,
  choice,
  onChoiceChange,
  catalog,
  onOpenModels,
  folder,
  folders,
  onFolderChange,
  attachments,
  onAttach,
  onRemoveAttachment,
  dictation,
  onConnector,
}: {
  draft: string;
  onDraftChange: (text: string) => void;
  onSubmit: () => void;
  canSend: boolean;
  /** La sesión trabaja: no se escribe y la flecha pasa a detener. */
  working: boolean;
  onStop: () => void;
  choice: CodeChoice;
  onChoiceChange: (next: CodeChoice) => void;
  catalog: CodeModelCatalog | null;
  onOpenModels: () => void;
  /** El nombre de la carpeta de la sesión. */
  folder: string | null;
  /**
   * Una sesión que todavía no arrancó elige su carpeta (el chip de carpeta del editor): entre los
   * repos que ya se usaron desde la PC. Sin esto, la carpeta sólo se muestra.
   */
  folders?: { workspace: string; name: string }[];
  onFolderChange?: (workspace: string) => void;
  attachments: CodeAttachmentChip[];
  onAttach: (source: AttachmentSource) => void;
  onRemoveAttachment: (key: string) => void;
  dictation: { stage: DictationStage; toggle: () => void; partial: string };
  onConnector: (id: ConnectorId) => void;
}) {
  const [open, setOpen] = useState<"plus" | "mode" | "folder" | null>(null);
  // Dónde está la caja en la pantalla: los menús se abren justo arriba, en una capa que cubre todo
  // para que tocar afuera los cierre (en Android un toque fuera de la caja no le llega a la caja).
  const wrapRef = useRef<ViewInstance | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  useEffect(() => {
    if (open) wrapRef.current?.measureInWindow((_x, y) => setAnchor(y));
  }, [open]);
  const canPickFolder = Boolean(folders && folders.length > 0 && onFolderChange);
  const hasDraft = draft.trim().length > 0;
  const mode = CODE_RUN_MODES.find((m) => m.value === choice.mode) ?? CODE_RUN_MODES[0]!;
  const modelRef = "modelRef" in choice.model ? choice.model.modelRef : catalog?.local.ref ?? "local";

  // `@` y `/` como en el escritorio: se suman al texto, con un espacio si hace falta.
  const insertToken = (token: string) => {
    onDraftChange(draft.length === 0 || draft.endsWith(" ") ? `${draft}${token}` : `${draft} ${token}`);
    setOpen(null);
  };

  return (
    <View ref={wrapRef} style={styles.wrap}>
      <MenuLayer open={open !== null && anchor !== null} anchor={anchor ?? 0} onClose={() => setOpen(null)} alignEnd={open === "mode"}>
      {open === "plus" && (
        <PlusMenu
          onAttach={(source) => {
            setOpen(null);
            onAttach(source);
          }}
          onToken={insertToken}
          onConnector={(id) => {
            setOpen(null);
            onConnector(id);
          }}
        />
      )}
      {open === "folder" && folders && onFolderChange && (
        <View style={styles.menu} accessibilityRole="menu">
          <View style={{ padding: 4 }}>
            <T style={styles.modeTitle}>Carpeta</T>
            {folders.map((item, index) => (
              <MenuRow
                key={item.workspace}
                index={index}
                label={item.name}
                checked={item.name === folder}
                onPress={() => {
                  onFolderChange(item.workspace);
                  setOpen(null);
                }}
              >
                <IconFolder size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              </MenuRow>
            ))}
          </View>
        </View>
      )}
      {open === "mode" && (
        <ModeMenu
          value={choice.mode}
          onPick={(next) => {
            onChoiceChange({ ...choice, mode: next });
            setOpen(null);
          }}
        />
      )}
      </MenuLayer>
      <Composer
        draft={draft}
        onDraftChange={onDraftChange}
        onSubmit={onSubmit}
        dictating={dictation}
        editable={!working}
        placeholder={working ? "Esperá a que termine" : "Planeá o construí — usá / y @"}
        above={
          attachments.length > 0 ? (
            <View style={styles.chips}>
              {attachments.map((item) => (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  accessibilityLabel={`Quitar ${item.name}`}
                  onPress={() => onRemoveAttachment(item.key)}
                  style={[styles.chip, !item.id && { opacity: 0.55 }]}
                >
                  <T numberOfLines={1} style={styles.chipText}>
                    {item.id ? item.name : `Subiendo ${item.name}…`}
                  </T>
                  <IconX size={12} color={colors.inkMuted} strokeWidth={2} />
                </Pressable>
              ))}
            </View>
          ) : undefined
        }
        leading={<AttachButton label="Agregar contexto" open={open === "plus"} onPress={() => setOpen((v) => (v === "plus" ? null : "plus"))} />}
        actions={
          <>
            {!working && <MicKey stage={dictation.stage} onPress={dictation.toggle} />}
            {working ? (
              <StopKey label="Detener la corrida" onPress={onStop} />
            ) : (
              hasDraft && (
                <RoundKey label="Enviar pedido" disabled={!canSend} onPress={onSubmit}>
                  <IconArrowUp size={19} color={colors.surface} strokeWidth={2.25} />
                </RoundKey>
              )
            )}
          </>
        }
      />
      {/* Afuera de la caja, debajo, como en el editor: la carpeta, el modo y el modelo. */}
      <View style={styles.below}>
        {folder || canPickFolder ? (
          <Pressable
            accessibilityRole={canPickFolder ? "button" : "text"}
            accessibilityLabel={`Carpeta: ${folder ?? "elegir"}`}
            disabled={!canPickFolder}
            onPress={() => setOpen((v) => (v === "folder" ? null : "folder"))}
            hitSlop={{ top: 8, bottom: 8 }}
            style={({ pressed }) => [styles.folder, pressed && { opacity: 0.6 }]}
          >
            <IconFolder size={13} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
            <T numberOfLines={1} style={styles.belowText}>
              {folder ?? "Elegí una carpeta"}
            </T>
            {canPickFolder && <IconChevronDown size={12} color={colors.inkFaint} strokeWidth={ICON_STROKE} />}
          </Pressable>
        ) : null}
        <View style={styles.belowRight}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Modo: ${mode.label}`}
            accessibilityState={{ expanded: open === "mode" }}
            onPress={() => setOpen((v) => (v === "mode" ? null : "mode"))}
            hitSlop={{ top: 8, bottom: 8 }}
            style={({ pressed }) => [styles.modeChip, pressed && { opacity: 0.6 }]}
          >
            <T style={styles.belowText}>{mode.label}</T>
            <IconChevronDown size={12} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
          </Pressable>
          <ModelPicker
            value={{ model: modelRef, effort: "" }}
            catalog={catalog as BotModelCatalog | null}
            onOpen={onOpenModels}
            onChange={(next) => onChoiceChange({ ...choice, model: { modelRef: next.model } })}
            label="Modelo de Código"
            style={styles.picker}
            above
            team={{ selected: "team" in choice.model, onSelect: () => onChoiceChange({ ...choice, model: { team: true } }) }}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * La capa de los menús de la caja: transparente y sobre toda la pantalla, con el menú justo arriba de
 * la caja (`anchor`, su borde de arriba). Tocar afuera lo cierra, como un menú del escritorio.
 */
function MenuLayer({ open, anchor, alignEnd, onClose, children }: { open: boolean; anchor: number; alignEnd: boolean; onClose: () => void; children: ReactNode }) {
  const { height } = useWindowDimensions();
  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Pressable accessibilityLabel="Cerrar el menú" style={StyleSheet.absoluteFill} onPress={onClose} />
      <View pointerEvents="box-none" style={[styles.layer, { bottom: Math.max(height - anchor + 6, 0), alignItems: alignEnd ? "flex-end" : "flex-start" }]}>
        {children}
      </View>
    </Modal>
  );
}

/** La flecha (o el cuadrado de detener) del editor: redonda y llena. */
function RoundKey({ label, disabled = false, onPress, children }: { label: string; disabled?: boolean; onPress: () => void; children: ReactNode }) {
  const press = usePressScale();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.round, disabled && { opacity: 0.45 }, { transform: [{ scale: press.scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** El `+` del editor: adjuntar, @ y /, y debajo los complementos (con scroll, como el escritorio). */
function PlusMenu({
  onAttach,
  onToken,
  onConnector,
}: {
  onAttach: (source: AttachmentSource) => void;
  onToken: (token: string) => void;
  onConnector: (id: ConnectorId) => void;
}) {
  // Las mismas filas que el `+` del editor: una sola para adjuntar (el selector del teléfono ya
  // ofrece fotos y archivos), `@` y `/`, y debajo los complementos.
  const rows: { key: string; label: string; icon: ReactNode; onPress: () => void; section?: string }[] = [
    { key: "attach", label: "Adjuntar archivo o imagen", icon: <IconPaperclip size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />, onPress: () => onAttach("file") },
    { key: "mention", label: "Mencionar contexto", icon: <IconAt size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />, onPress: () => onToken("@") },
    { key: "module", label: "Invocar módulo", icon: <IconSlash size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />, onPress: () => onToken("/") },
    // Sólo los de siempre, como el `+` del editor: con todos, el menú no entra en la pantalla.
    ...CONNECTORS.filter((connector) => connector.menu).map((connector, index) => {
      return {
        key: `connect-${connector.id}`,
        label: connector.label,
        icon: <ConnectorIcon id={connector.id} size={15} />,
        onPress: () => onConnector(connector.id),
        section: index === 0 ? "Conexiones" : undefined,
      };
    }),
  ];
  return (
    <View style={styles.menu} accessibilityRole="menu">
      {/* Se ve hasta GitHub y el resto scrollea, como el escritorio. La barra de la web es gruesa: ahí no va. */}
      <ScrollView
        style={{ maxHeight: 246 }}
        contentContainerStyle={{ padding: 4 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={Platform.OS !== "web"}
      >
        {rows.map((row, index) => (
          <View key={row.key}>
            {row.section && <T style={[styles.menuSection, styles.menuSectionRule]}>{row.section.toUpperCase()}</T>}
            <MenuRow index={index} label={row.label} onPress={row.onPress}>
              {row.icon}
            </MenuRow>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

/** El menú «Modo» del editor: cada modo con su descripción y la marca en el elegido. */
function ModeMenu({ value, onPick }: { value: CodeRunMode; onPick: (mode: CodeRunMode) => void }) {
  return (
    <View style={[styles.menu, styles.modeMenu]} accessibilityRole="menu">
      <View style={{ padding: 4 }}>
        <T style={styles.modeTitle}>Modo</T>
        {CODE_RUN_MODES.map((mode, index) => {
          const checked = mode.value === value;
          return (
            <MenuRow key={mode.value} index={index} label={mode.label} hint={mode.hint} checked={checked} onPress={() => onPick(mode.value)} />
          );
        })}
      </View>
    </View>
  );
}

function MenuRow({
  index,
  label,
  hint,
  checked = false,
  onPress,
  children,
}: {
  index: number;
  label: string;
  hint?: string;
  checked?: boolean;
  onPress: () => void;
  children?: ReactNode;
}) {
  const rowIn = useRowIn(index);
  return (
    <Animated.View style={rowIn}>
      <Pressable
        accessibilityRole="menuitem"
        accessibilityState={hint ? { checked } : undefined}
        onPress={onPress}
        style={({ pressed }) => [styles.menuRow, (pressed || checked) && { backgroundColor: colors.edge }]}
      >
        {children ? <View style={styles.menuIcon}>{children}</View> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <T weight="medium" style={styles.menuLabel}>
            {label}
          </T>
          {hint ? (
            <T numberOfLines={1} style={styles.hint}>
              {hint}
            </T>
          ) : null}
        </View>
        {checked && <IconCheck size={15} color={colors.ink} strokeWidth={2} />}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  layer: { position: "absolute", left: 12, right: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 4 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: 220,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.key - 2,
    backgroundColor: colors.keycap,
  },
  chipText: { flexShrink: 1, fontSize: 12, color: colors.inkSoft },
  round: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink },
  below: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, minHeight: 28 },
  folder: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, minWidth: 0 },
  belowRight: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 },
  belowText: { fontSize: 12, color: colors.inkFaint },
  modeChip: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 4 },
  picker: { flexShrink: 1 },
  // El `Popover` + `Menu` del escritorio: fondo levantado, borde fino, esquinas de 12 y su sombra.
  menu: {
    alignSelf: "flex-start",
    minWidth: 236,
    borderRadius: radius.card,
    backgroundColor: colors.raised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
    shadowColor: "#000",
    shadowOpacity: 0.55,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 12 },
    elevation: 10,
  },
  modeMenu: { alignSelf: "flex-end", width: 280 },
  modeTitle: { fontSize: 12, color: colors.inkFaint, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 },
  // «COMPLEMENTOS»: chiquito, en mayúsculas y espaciado, con la línea que lo separa de lo de arriba.
  menuSection: { fontSize: 10.5, letterSpacing: 0.8, color: colors.inkFaint, paddingHorizontal: 12, paddingBottom: 4 },
  menuSectionRule: { marginTop: 4, paddingTop: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.key - 2,
  },
  menuIcon: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  menuLabel: { fontSize: 14, color: colors.ink },
  hint: { fontSize: 11.5, color: colors.inkFaint, marginTop: 1 },
});
