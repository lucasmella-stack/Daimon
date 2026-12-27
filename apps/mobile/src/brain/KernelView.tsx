import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  engineFacts,
  KERNEL_HELP,
  kernelStatusLabel,
  MODULE_FRIENDLY_NAMES,
  moduleRows,
  RESIDENCY_LABEL,
  type KernelState,
  type LocalTeam,
  type ModuleRow,
  type PointerAvailability,
} from "@daimon/core";
import { IconChevronRight } from "@tabler/icons-react-native";

import { colors, ICON_STROKE } from "../theme";
import { HelpButton, HelpText } from "../components/HelpHint";
import { T } from "../components/ui";
import { moduleIconById } from "./moduleIcons";
import { useKernel } from "./useKernel";

/** El color va en el ícono del módulo; el texto queda igual (`KernelPreview` del escritorio). */
const BADGE_COLOR: Record<PointerAvailability, string> = {
  precargado: "#10b981",
  texto: colors.inkMuted,
  apagado: colors.inkFaint,
  "no instalado": "#f59e0b",
};

/** El punto de la residencia: verde sólo si trabajó por KV (`ResidencyIndicator` del escritorio). */
const RESIDENCY_DOT = { working: "#10b981", ready: "#0ea5e9", stale: "#f59e0b", absent: "#f59e0b", unknown: "#94a3b8" } as const;

/** Una tarjeta del tablero (`DeckPanel` del escritorio): el rótulo, su «?» y el contenido. */
function DeckPanel({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.panel} accessibilityLabel={title}>
      <View style={styles.panelHead}>
        <T style={styles.panelTitle}>{title.toUpperCase()}</T>
        <HelpButton label={title} open={open} onPress={() => setOpen((value) => !value)} />
      </View>
      {open && (
        <View style={styles.help}>
          <HelpText>{help}</HelpText>
        </View>
      )}
      {children}
    </View>
  );
}

function Figure({ children }: { children: ReactNode }) {
  return <View style={styles.figure}>{children}</View>;
}

function ModuleChips({ rows, label }: { rows: ModuleRow[]; label: string }) {
  return (
    <View accessibilityLabel={label} style={styles.chips}>
      {rows.map((row) => {
        const Icon = moduleIconById(row.id);
        const off = row.availability === "apagado" || row.availability === "no instalado";
        return (
          <View key={row.id} style={styles.chip} accessible accessibilityLabel={`${MODULE_FRIENDLY_NAMES[row.id] ?? row.id}: ${row.availability}`}>
            <Icon size={14} color={BADGE_COLOR[row.availability]} strokeWidth={ICON_STROKE} />
            <T numberOfLines={1} style={[styles.chipText, off && { color: colors.inkMuted }]}>
              {MODULE_FRIENDLY_NAMES[row.id] ?? row.id}
            </T>
            {/* La etiqueta va sólo en el que se sale de lo común: apagado o sin instalar. */}
            {off && <T style={styles.chipBadge}>{row.availability}</T>}
          </View>
        );
      })}
    </View>
  );
}

/** Una fila que se despliega: el detalle de una tarjeta queda cerrado hasta que se lo pide. */
function Detail({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.divided}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={styles.detailRow}>
        <IconChevronRight size={14} color={colors.inkFaint} strokeWidth={ICON_STROKE} style={open ? { transform: [{ rotate: "90deg" }] } : undefined} />
        <T numberOfLines={1} style={styles.detailTitle}>
          {title}
        </T>
        {count !== undefined && <T style={styles.count}>{count}</T>}
      </Pressable>
      {open && children}
    </View>
  );
}

function StatusFigure({ online, loaded }: { online: boolean; loaded: boolean }) {
  const { ok, label } = kernelStatusLabel(online, loaded);
  return (
    <Figure>
      <View style={styles.statusLine}>
        <View style={[styles.dot, { backgroundColor: ok ? "#10b981" : "#f43f5e" }]} />
        <T style={styles.figureText}>{label}</T>
      </View>
    </Figure>
  );
}

function EngineFacts({ kernel, team }: { kernel: KernelState; team: LocalTeam | null | undefined }) {
  const native = kernel.engine.kind === "llama-native";
  return (
    <>
      {native && (
        <View style={[styles.factRow, styles.divided]}>
          <T style={styles.factTitle}>Residencia</T>
          <View style={styles.residency}>
            <View style={styles.statusLine}>
              <View style={[styles.dot, { backgroundColor: RESIDENCY_DOT[kernel.engine.residency.state] }]} />
              <T style={styles.factValue}>{RESIDENCY_LABEL[kernel.engine.residency.state]}</T>
            </View>
            {kernel.engine.residency.detail ? <T style={styles.residencyDetail}>{kernel.engine.residency.detail}</T> : null}
          </View>
        </View>
      )}
      {engineFacts(kernel, team).map((fact) => (
        <View key={fact.title} style={[styles.factRow, styles.divided]}>
          <T style={styles.factTitle}>{fact.title}</T>
          <T numberOfLines={1} style={styles.factValue}>
            {fact.value}
          </T>
        </View>
      ))}
    </>
  );
}

/**
 * El Kernel del Cerebro, las dos tarjetas del escritorio (`KernelPreview`) en una columna: el
 * **estado** del motor y **lo que sabe**, cada una con su cifra arriba y el detalle plegado (Lucas,
 * 23/12: acá seguían las tres columnas viejas). De lectura: los módulos se prenden en Módulos.
 */
export function KernelView() {
  const { kernel, team, error } = useKernel();
  if (!kernel) {
    return <T style={error ? styles.error : styles.empty}>{error ? `No se pudo cargar el estado del kernel: ${error}` : "Cargando el cerebro…"}</T>;
  }
  const content = kernel.content;
  const knows = `${KERNEL_HELP.always} ${KERNEL_HELP.onDemand}`;
  const engine = (
    <DeckPanel title="Estado" help={KERNEL_HELP.engine}>
      <StatusFigure online={kernel.engine.online} loaded={Boolean(content)} />
      <Detail title="Detalle del motor">
        <EngineFacts kernel={kernel} team={team} />
      </Detail>
    </DeckPanel>
  );
  if (!content) {
    return (
      <ScrollView contentContainerStyle={styles.deck}>
        {engine}
        <DeckPanel title="Lo que sabe" help={knows}>
          <T style={styles.empty}>El host no manda lo que sabe el kernel (versión vieja o sin corpora/kernel.json).</T>
        </DeckPanel>
      </ScrollView>
    );
  }
  const facts = content.sections.reduce((sum, section) => sum + section.facts.length, 0);
  const rows = moduleRows(content, kernel.modules);
  const fixed = rows.filter((row) => row.availability === "precargado");
  const onDemand = rows.filter((row) => row.availability !== "precargado");
  const installed = onDemand.filter((row) => row.availability !== "no instalado").length;
  const tokens = kernel.kernel?.corpusTokens ?? null;
  return (
    <ScrollView contentContainerStyle={styles.deck}>
      {engine}
      <DeckPanel title="Lo que sabe" help={knows}>
        <Figure>
          <T style={styles.figureText}>
            {facts} hechos
            <T style={styles.figureSub}> · {fixed.length + installed} módulos activos</T>
            {tokens !== null && <T style={styles.figureFaint}> · {tokens.toLocaleString()} tokens</T>}
          </T>
        </Figure>
        {content.sections.map((section) => (
          <Detail key={section.title} title={section.title} count={section.facts.length}>
            {section.facts.map((fact) => (
              <T key={fact.key} style={styles.fact}>
                <T style={{ color: colors.ink }}>{fact.value}</T>
                <T style={{ color: colors.inkMuted }}> — {fact.is}</T>
              </T>
            ))}
          </Detail>
        ))}
        {fixed.length > 0 && (
          <Detail title="Módulos que van siempre" count={fixed.length}>
            <ModuleChips label="Módulos que van siempre" rows={fixed} />
          </Detail>
        )}
        <Detail title="Módulos a pedido" count={installed}>
          <ModuleChips label="Módulos a pedido" rows={onDemand} />
        </Detail>
      </DeckPanel>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  deck: { gap: 8, padding: 8, paddingBottom: 24 },
  // Los paneles del tablero del escritorio (`DeckPanel`): relleno apenas más claro, sin borde.
  panel: { backgroundColor: colors.userBubble, borderRadius: 12, overflow: "hidden" },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  panelTitle: { fontSize: 10.5, letterSpacing: 0.6, color: colors.inkFaint },
  help: { paddingHorizontal: 16, paddingBottom: 8 },
  figure: { paddingHorizontal: 16, paddingBottom: 12, paddingTop: 2 },
  figureText: { fontSize: 20, color: colors.ink },
  figureSub: { fontSize: 14, color: colors.inkMuted },
  figureFaint: { fontSize: 12, color: colors.inkFaint },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge },
  detailRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  detailTitle: { flex: 1, minWidth: 0, fontSize: 14, color: colors.ink },
  count: { fontSize: 12, color: colors.inkFaint, fontVariant: ["tabular-nums"] },
  fact: { fontSize: 13.5, lineHeight: 20, paddingLeft: 38, paddingRight: 16, paddingBottom: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 12 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    width: "48.5%",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  chipText: { flexShrink: 1, minWidth: 0, fontSize: 12, color: colors.ink },
  chipBadge: { marginLeft: "auto", fontSize: 10.5, color: colors.inkFaint },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  factRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  factTitle: { fontSize: 12, color: colors.inkMuted },
  factValue: { flexShrink: 1, minWidth: 0, textAlign: "right", fontSize: 13.5, color: colors.ink },
  residency: { flexShrink: 1, minWidth: 0, alignItems: "flex-end", gap: 3 },
  residencyDetail: { fontSize: 11.5, lineHeight: 16, textAlign: "right", color: colors.inkFaint },
  empty: { fontSize: 13.5, lineHeight: 20, color: colors.inkMuted, padding: 16 },
  error: { fontSize: 13.5, lineHeight: 20, color: colors.danger, padding: 16 },
});
