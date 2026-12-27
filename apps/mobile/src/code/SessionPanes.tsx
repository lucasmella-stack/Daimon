import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  codeRunContext,
  codeRunState,
  diffTotals,
  formatContext,
  parseUnifiedDiff,
  type CodeRun,
  type CodeSessionDetail,
  type DiffFile,
} from "@daimon/core";
import {
  IconChevronDown,
  IconChevronRight,
  IconCircleDashed,
  IconDeviceLaptop,
  IconFileDiff,
  IconFolder,
  IconFolderOpen,
  IconGitBranch,
  IconLayoutList,
  IconTerminal,
  IconWorld,
  IconX,
} from "@tabler/icons-react-native";

import { codeClient } from "../bots/client";
import { BrowserPane } from "./browser/BrowserPane";
import { FolderPane } from "./FolderPane";
import { GitPane } from "./GitPane";
import { TerminalPane } from "./TerminalPane";
import { T } from "../components/ui";
import { colors, editor, font, ICON_STROKE, mono, radius } from "../theme";
import { useHelpPress } from "../help/helpContext";

/** Los paneles de la sesión, los del escritorio (`PANE_META`), en su mismo orden. */
export type SessionPane = "summary" | "terminal" | "diff" | "browser" | "folder" | "git";

const PANES: { id: SessionPane; label: string; Icon: typeof IconLayoutList }[] = [
  { id: "summary", label: "Resumen", Icon: IconLayoutList },
  { id: "terminal", label: "Terminal", Icon: IconTerminal },
  { id: "diff", label: "Cambios", Icon: IconFileDiff },
  { id: "browser", label: "Navegador", Icon: IconWorld },
  { id: "folder", label: "Carpeta", Icon: IconFolderOpen },
  { id: "git", label: "Git", Icon: IconGitBranch },
];

/**
 * Un ícono por panel, como `PaneToggles` del escritorio: un toque lo abre sobre la charla y otro lo
 * cierra; el abierto con el relleno de una tecla.
 */
function PaneToggle({ id, label, Icon, on, onToggle }: (typeof PANES)[number] & { on: boolean; onToggle: (pane: SessionPane) => void }) {
  const help = useHelpPress({ label, kind: "botón de panel", region: "la barra de la sesión de Código" });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      hitSlop={4}
      onPress={() => onToggle(id)}
      {...help}
      style={({ pressed }) => [styles.toggle, on && styles.toggleOn, pressed && !on && { backgroundColor: colors.edge }]}
    >
      <Icon size={18} color={on ? colors.ink : colors.inkMuted} strokeWidth={ICON_STROKE} />
    </Pressable>
  );
}

export function PaneToggles({ open, onToggle }: { open: SessionPane | null; onToggle: (pane: SessionPane) => void }) {
  return (
    <View style={styles.toggles}>
      {PANES.map((pane) => (
        <PaneToggle key={pane.id} {...pane} on={open === pane.id} onToggle={onToggle} />
      ))}
    </View>
  );
}

/** Los cambios de la última corrida que tuvo copia: los lee una vez por corrida. */
function useRunDiff(runId: string | null): { files: DiffFile[] | null; error: string | null } {
  const [state, setState] = useState<{ files: DiffFile[] | null; error: string | null }>({ files: null, error: null });
  useEffect(() => {
    if (!runId) {
      setState({ files: [], error: null });
      return;
    }
    let alive = true;
    setState({ files: null, error: null });
    codeClient
      .fetchRunDiff(runId)
      .then(({ diff }) => alive && setState({ files: parseUnifiedDiff(diff), error: null }))
      .catch((cause: unknown) => alive && setState({ files: [], error: cause instanceof Error ? cause.message : String(cause) }));
    return () => {
      alive = false;
    };
  }, [runId]);
  return state;
}

function lastRun(session: CodeSessionDetail | null): CodeRun | null {
  const runs = [...(session?.runs ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return runs.at(-1) ?? null;
}

/** El panel abierto, sobre la charla y debajo de la barra de la sesión. */
// La última página del Navegador, por sesión, mientras la app está abierta: cerrar y volver a abrir
// el panel no la pierde.
const browserPages = new Map<string, string>();

export function SessionPaneView({
  pane,
  session,
  onOpenDiff,
  onClose,
}: {
  pane: SessionPane;
  session: CodeSessionDetail | null;
  onOpenDiff: () => void;
  /** La × del marco: cierra el panel, como tocar otra vez su botón. */
  onClose: () => void;
}) {
  const [browserUrl, setBrowserUrlState] = useState<string | null>(session ? browserPages.get(session.id) ?? null : null);
  const setBrowserUrl = (next: string) => {
    if (session) browserPages.set(session.id, next);
    setBrowserUrlState(next);
  };
  const run = lastRun(session);
  const diff = useRunDiff(run?.id ?? null);
  const meta = PANES.find((item) => item.id === pane)!;
  const metadata = (session?.metadata ?? {}) as { source_workspace?: unknown };
  const folder =
    (typeof metadata.source_workspace === "string" ? metadata.source_workspace : "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "daimon";
  // La Terminal lleva su propio encabezado, el del escritorio (con sus pestañas).
  if (pane === "terminal") {
    return <View style={styles.pane}>{session ? <TerminalPane sessionId={session.id} folder={folder} onClose={onClose} /> : null}</View>;
  }
  return (
    <View style={styles.pane}>
      {/* Con un solo panel a la vista, el encabezado del escritorio: su nombre y la × que lo cierra. */}
      <View style={styles.frame}>
        <T style={styles.frameTitle}>{meta.label}</T>
        <Pressable accessibilityRole="button" accessibilityLabel={`Cerrar ${meta.label}`} onPress={onClose} hitSlop={8} style={styles.frameClose}>
          <IconX size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Pressable>
      </View>
      {pane === "summary" ? (
        <SummaryPane session={session} run={run} diff={diff} onOpenDiff={onOpenDiff} />
      ) : pane === "folder" ? (
        session ? <FolderPane sessionId={session.id} /> : null
      ) : pane === "browser" ? (
        <BrowserPane initialUrl={browserUrl} onUrlChange={setBrowserUrl} />
      ) : pane === "git" ? (
        session ? <GitPane sessionId={session.id} /> : null
      ) : (
        <DiffPane diff={diff} />
      )}
    </View>
  );
}

/**
 * El Resumen del escritorio (`SummaryPane`), con lo que el teléfono sabe: dónde corre, el contexto,
 * los cambios y las corridas. Resultados y Conectores quedan para la PC.
 */
function SummaryPane({
  session,
  run,
  diff,
  onOpenDiff,
}: {
  session: CodeSessionDetail | null;
  run: CodeRun | null;
  diff: { files: DiffFile[] | null; error: string | null };
  onOpenDiff: () => void;
}) {
  const metadata = (session?.metadata ?? {}) as { source_workspace?: unknown; git?: { branch?: unknown } };
  const workspace = typeof metadata.source_workspace === "string" ? metadata.source_workspace : "";
  const folder = workspace.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "—";
  const branch = typeof metadata.git?.branch === "string" ? metadata.git.branch : null;
  const runs = session?.runs ?? [];
  const running = runs.filter((item) => codeRunState(item) === "working");
  const finished = runs.length - running.length;
  const context = formatContext(codeRunContext(run), Boolean(run), running.length > 0);
  const totals = diffTotals(diff.files ?? []);

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <Section title="Entorno">
        <Row icon={<IconDeviceLaptop size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}>Esta computadora</Row>
        <Row icon={<IconFolder size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}>{folder}</Row>
        {branch && <Row icon={<IconGitBranch size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}>{branch}</Row>}
      </Section>
      <Section title="Contexto" aside={context.text}>
        {context.percent !== null && (
          <View accessibilityRole="progressbar" accessibilityLabel="Contexto usado" style={styles.meter}>
            <View style={[styles.meterFill, { width: `${context.percent}%` }]} />
          </View>
        )}
      </Section>
      <Section title="Cambios">
        {diff.files === null ? (
          <T style={styles.empty}>Leyendo los cambios…</T>
        ) : diff.error ? (
          <T style={styles.error}>{diff.error}</T>
        ) : totals.files === 0 ? (
          <T style={styles.empty}>{run ? "Sin cambios" : "Sin corridas"}</T>
        ) : (
          <Pressable accessibilityRole="button" onPress={onOpenDiff} style={({ pressed }) => [styles.rowButton, pressed && { backgroundColor: colors.edge }]}>
            <IconFileDiff size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
            <T style={styles.rowText}>
              {totals.files === 1 ? "1 archivo" : `${totals.files} archivos`} <T style={styles.add}>+{totals.additions}</T>{" "}
              <T style={styles.del}>−{totals.deletions}</T>
            </T>
          </Pressable>
        )}
      </Section>
      <Section title="Tareas en segundo plano">
        {running.length === 0 ? (
          <T style={styles.empty}>Ninguna corriendo</T>
        ) : (
          running.map((item) => (
            <Row key={item.id} icon={<IconCircleDashed size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}>
              {item.objective}
            </Row>
          ))
        )}
        {finished > 0 && (
          <Row icon={<IconCircleDashed size={15} color={colors.inkFaint} strokeWidth={ICON_STROKE} />}>
            {finished === 1 ? "1 finalizada" : `${finished} finalizadas`}
          </Row>
        )}
      </Section>
    </ScrollView>
  );
}

/** Cambios, como el `DiffPane` del escritorio: cada archivo con sus +/−, y al tocarlo sus líneas. */
function DiffPane({ diff }: { diff: { files: DiffFile[] | null; error: string | null } }) {
  const [openFiles, setOpenFiles] = useState<Set<string>>(new Set());
  if (diff.files === null) return <T style={[styles.empty, styles.padded]}>Leyendo los cambios…</T>;
  if (diff.error) return <T style={[styles.error, styles.padded]}>{diff.error}</T>;
  if (diff.files.length === 0) return <T style={[styles.empty, styles.padded]}>Sin cambios en esta sesión.</T>;
  const toggle = (path: string) =>
    setOpenFiles((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      {diff.files.map((file) => {
        const expanded = openFiles.has(file.path);
        return (
          <View key={file.path} style={styles.file}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => toggle(file.path)}
              style={({ pressed }) => [styles.fileHead, pressed && { backgroundColor: colors.edge }]}
            >
              {expanded ? (
                <IconChevronDown size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              ) : (
                <IconChevronRight size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              )}
              <T numberOfLines={1} style={styles.filePath}>
                {file.path}
              </T>
              <T style={styles.add}>+{file.additions}</T>
              <T style={styles.del}>−{file.deletions}</T>
            </Pressable>
            {expanded && (
              <ScrollView horizontal contentContainerStyle={styles.lines}>
                {/* A todo lo ancho: el fondo de una línea agregada o quitada llega hasta el borde. */}
                <View style={{ flexGrow: 1 }}>
                  {file.status === "binary" ? (
                    <T style={styles.empty}>Archivo binario.</T>
                  ) : (
                    file.lines.map((line, index) => (
                      <T
                        key={index}
                        selectable
                        style={[
                          styles.line,
                          line.kind === "add" && styles.lineAdd,
                          line.kind === "del" && styles.lineDel,
                          line.kind === "meta" && styles.lineMeta,
                        ]}
                      >
                        {line.text}
                      </T>
                    ))
                  )}
                </View>
              </ScrollView>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

function Section({ title, aside, children }: { title: string; aside?: string; children?: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <T weight="medium" style={styles.sectionTitle}>
          {title}
        </T>
        {aside ? <T style={styles.aside}>{aside}</T> : null}
      </View>
      {children}
    </View>
  );
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <View style={styles.row}>
      {icon}
      <T numberOfLines={2} style={styles.rowText}>
        {children}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  toggles: { flexDirection: "row", alignItems: "center", gap: 2 },
  toggle: { width: 34, height: 32, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  // El abierto, con el relleno de una tecla (`keycap` del escritorio).
  toggleOn: { backgroundColor: colors.keycap },
  pane: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: editor.chatBg },
  frame: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 8, paddingVertical: 6, minHeight: 42 },
  frameTitle: { flex: 1, fontSize: 14.5, color: colors.ink },
  frameClose: { width: 30, height: 30, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  scroll: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 24 },
  padded: { paddingHorizontal: 20, paddingTop: 16 },
  // Las secciones separadas por una divisoria, sin cajas adentro de cajas.
  section: { paddingHorizontal: 8, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge, gap: 8 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  sectionTitle: { fontSize: 13, color: colors.ink },
  aside: { fontSize: 12, color: colors.inkFaint },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  rowButton: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: -6, paddingHorizontal: 6, paddingVertical: 6, borderRadius: radius.key - 3 },
  rowText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.inkSoft },
  meter: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: colors.field },
  meterFill: { height: "100%", borderRadius: 2, backgroundColor: colors.accent },
  empty: { fontSize: 13, color: colors.inkFaint },
  error: { fontSize: 13, color: colors.danger },
  add: { fontSize: 12.5, color: colors.ok },
  del: { fontSize: 12.5, color: colors.danger },
  file: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  fileHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 11, borderRadius: radius.key - 3 },
  filePath: { flex: 1, minWidth: 0, fontSize: 13, color: colors.inkSoft },
  lines: { flexGrow: 1, paddingHorizontal: 8, paddingBottom: 10 },
  line: { fontFamily: mono.regular, fontSize: 12, lineHeight: 18, color: colors.inkMuted, paddingRight: 12 },
  lineAdd: { color: colors.ok, backgroundColor: "rgba(110,231,183,0.08)" },
  lineDel: { color: colors.danger, backgroundColor: "rgba(253,164,175,0.08)" },
  lineMeta: { color: colors.accent },
});
