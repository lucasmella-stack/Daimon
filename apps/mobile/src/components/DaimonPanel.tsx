import { useEffect, useState } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import {
  botTimeAgo,
  sessionsByRepo,
  type ChatSummary,
  type CodeSession,
  type PhoneAccount,
} from "@daimon/core";
import {
  IconAlertTriangle,
  IconArchive,
  IconBrain,
  IconChevronDown,
  IconChevronRight,
  IconCode,
  IconDots,
  IconHandStop,
  IconPin,
  IconPinFilled,
  IconPinnedOff,
  IconPlayerPause,
  IconDeviceDesktopCode,
  IconFolderCode,
  IconMessage,
  IconMessageDots,
  IconPlus,
  IconUser,
} from "@tabler/icons-react-native";

import { codeClient, fetchAccount } from "../bots/client";
import { isPinned, pinnedFirst, sessionStatus, useCollapsedRepos } from "../code/sessionList";

import { useProfile } from "../settings/useProfile";
import { colors, editor, ICON_STROKE, radius } from "../theme";
import { BrainTab } from "../brain/BrainTab";
import { useHelp } from "../help/helpContext";
import type { BrainSection } from "../brain/sections";
import { ActionSheet, type SheetAction } from "./ActionSheet";
import { ReportKey } from "../report/ReportSheet";
import { DrawerPanel } from "./DrawerPanel";
import { PanelBots } from "./PanelBots";
import { usePanelTab, type PanelTab } from "./panelTab";
import { WorkingIcon } from "./WorkingIcon";
import { useCodeSessionState } from "../code/CodeActivityProvider";
import { UpdateButton } from "./UpdateButton";
import { T } from "./ui";


const TABS: { value: PanelTab; label: string; Icon: typeof IconBrain }[] = [
  { value: "chat", label: "Chat", Icon: IconMessageDots },
  { value: "editor", label: "Editor", Icon: IconDeviceDesktopCode },
  { value: "cerebro", label: "Cerebro", Icon: IconBrain },
];

/**
 * El panel de la pestaña Daimon, el de la PC sin los bots (están en la barra de abajo): arriba las tres pestañas en ícono y abajo lo de cada una.
 * Chat: Crear y lo reciente. Editor: las sesiones de Código por repo. Cerebro: el estado de la PC.
 * Al pie, vos, que abre los Ajustes.
 */
export function DaimonPanel({
  chats,
  sessions,
  sessionsError,
  activeId,
  activeSessionId = null,
  onOpen,
  onOpenSession,
  onNew,
  onProjects,
  onOpenBot,
  onNewSession,
  onSettings,
  onClosed,
  activeBrain = null,
  onOpenBrain,
}: {
  chats: ChatSummary[];
  /** Las sesiones de Código de la PC; `null` mientras se leen. */
  sessions: CodeSession[] | null;
  /** Por qué no se pudieron leer: sin esto, una falla se veía igual que no tener sesiones. */
  sessionsError: string | null;
  onOpenSession: (sessionId: string) => void;
  activeId: string | null;
  /** La sesión de Código abierta: se marca en la pestaña Editor, como la charla en Chat. */
  activeSessionId?: string | null;
  onOpen: (chatId: string) => void;
  onNew: () => void;
  /** Los proyectos documentales (§7 bis). */
  onProjects: () => void;
  /** Abre la charla de un bot (o la de Mr. Bot Boss): los bots viven en el panel, no en una barra. */
  onOpenBot: (threadId: string) => void;
  /** Una sesión de Código nueva, en ese repo o (sin él) en el último que se usó. */
  onNewSession: (workspace?: string) => void;
  onSettings: () => void;
  onClosed: () => void;
  /** La sección del Cerebro que se está mirando, para marcarla en el menú. */
  activeBrain?: BrainSection | null;
  /** Abre una sección del Cerebro (Kernel, misMEM, Agentes…) en su pantalla. */
  onOpenBrain: (section: BrainSection) => void;
}) {
  const { profile } = useProfile();
  const account = usePhoneAccount();
  const help = useHelp();
  // La última pestaña en la que estuvo la persona, no siempre Chat.
  const [tab, setTab] = usePanelTab();
  // Como el pie del escritorio: el nombre y el correo de la cuenta de la PC.
  const displayName = account?.name || profile.name.trim() || "Daimon local";
  const email = account?.email || "sesión local";

  // Las pestañas de la PC en la línea del botón de menú: sólo íconos, la elegida con
  // relleno sólido, más chicas para que entren.
  const tabs = (
    <View style={styles.tabs} accessibilityRole="tablist">
      {TABS.map(({ value, label, Icon }) => {
        const on = tab === value;
        return (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: on }}
            onPress={() => setTab(value)}
            style={[styles.tab, on && styles.tabOn]}
          >
            <Icon size={17} color={on ? colors.ink : colors.inkFaint} strokeWidth={ICON_STROKE} />
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <DrawerPanel onClosed={onClosed} header={tabs}>
      {(close) => (
        <View style={styles.flex}>
          {tab === "editor" ? (
            <EditorTab
              sessions={sessions}
              error={sessionsError}
              activeSessionId={activeSessionId}
              onOpen={(id) => {
                onOpenSession(id);
                close();
              }}
              onNew={(workspace) => {
                onNewSession(workspace);
                close();
              }}
            />
          ) : tab === "cerebro" ? (
            <BrainTab
              active={activeBrain}
              onOpen={(section) => {
                onOpenBrain(section);
                close();
              }}
              // Prender o apagar la Ayuda; prendida, se cierra el panel para señalar la pantalla.
              onHelp={() => {
                const next = !help.on;
                help.setOn(next);
                if (next) close();
              }}
            />
          ) : (
            // Una sola lista que scrollea entera: Crear, Proyectos, Bots y Recientes, como la barra del escritorio.
            <FlatList
              data={chats}
              keyExtractor={(chat) => chat.id}
              contentContainerStyle={styles.list}
              ListHeaderComponent={
                <>
                  <Row
                    label="Crear"
                    icon={<IconPlus size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}
                    onPress={() => {
                      onNew();
                      close();
                    }}
                  />
                  <Row
                    label="Proyectos"
                    icon={<IconFolderCode size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}
                    onPress={() => {
                      onProjects();
                      close();
                    }}
                  />
                  <PanelBots
                    onOpen={(threadId) => {
                      onOpenBot(threadId);
                      close();
                    }}
                  />
                  <T style={styles.section}>Recientes</T>
                </>
              }
              ListEmptyComponent={<T style={styles.empty}>Todavía no hay charlas. La primera se guarda al mandar.</T>}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: item.id === activeId }}
                  onPress={() => {
                    onOpen(item.id);
                    close();
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    item.id === activeId && styles.selected,
                    pressed && { backgroundColor: colors.keycap },
                  ]}
                >
                  <IconMessage size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                  <T numberOfLines={1} style={styles.chatTitle}>
                    {item.title || "Charla sin título"}
                  </T>
                  <T style={styles.time}>{botTimeAgo(item.updated_at)}</T>
                </Pressable>
              )}
            />
          )}
          <UpdateButton />
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Cuenta: ${displayName}. Abre los Ajustes`}
              onPress={() => {
                onSettings();
                close();
              }}
              style={({ pressed }) => [
                styles.me,
                pressed && { backgroundColor: colors.keycap },
              ]}
            >
              <View style={styles.avatar}>
                <IconUser size={17} color={colors.inkSoft} strokeWidth={2} />
              </View>
              <View style={styles.meText}>
                <T numberOfLines={1} style={styles.meName}>
                  {displayName}
                </T>
                <T numberOfLines={1} style={styles.meEmail}>
                  {email}
                </T>
              </View>
              <IconChevronDown size={18} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
            </Pressable>
            <ReportKey />
          </View>
        </View>
      )}
    </DrawerPanel>
  );
}

/** La cuenta de la PC, guardada en memoria: abrir el panel otra vez no hace parpadear el pie. */
let knownAccount: PhoneAccount | null = null;

function usePhoneAccount(): PhoneAccount | null {
  const [account, setAccount] = useState(knownAccount);
  useEffect(() => {
    let alive = true;
    fetchAccount()
      .then((next) => {
        knownAccount = next;
        if (alive) setAccount(next);
      })
      // Sin la PC a mano el pie queda con lo que se sabía; no es algo que la persona tenga que ver.
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer la cuenta de la PC:", cause));
    return () => {
      alive = false;
    };
  }, []);
  return account;
}

/** Las sesiones de Código de la PC, agrupadas por repo como en la barra del Editor. */
function EditorTab({
  sessions,
  error,
  activeSessionId,
  onOpen,
  onNew,
}: {
  sessions: CodeSession[] | null;
  error: string | null;
  activeSessionId: string | null;
  onOpen: (sessionId: string) => void;
  onNew: (workspace?: string) => void;
}) {
  // Fijar y archivar se ven al toque: lo cambiado va encima de lo leído hasta que el panel relee.
  const [changes, setChanges] = useState<Record<string, { pinned?: boolean; archived?: boolean }>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<CodeSession | null>(null);
  const [collapsed, toggleCollapsed] = useCollapsedRepos();
  const current = (sessions ?? []).map((session) => {
    const change = changes[session.id];
    if (!change) return session;
    return { ...session, archived: change.archived ?? session.archived, metadata: { ...session.metadata, ...change } };
  });
  const repos = sessions ? sessionsByRepo(current) : [];

  const update = async (session: CodeSession, change: { pinned?: boolean; archived?: boolean }) => {
    setMenuFor(null);
    setActionError(null);
    const before = changes[session.id];
    setChanges((all) => ({ ...all, [session.id]: { ...all[session.id], ...change } }));
    try {
      await codeClient.updateSession(session.id, change);
    } catch (cause) {
      // No se guardó: la fila vuelve a como estaba y se dice por qué.
      setChanges((all) => ({ ...all, [session.id]: before ?? {} }));
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.list}>
      {/* Como el «Crear» de la pestaña Chat: una sesión nueva en el último repo que se usó. */}
      <Row
        label="Crear"
        icon={<IconPlus size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />}
        onPress={() => onNew()}
      />
      {error && (
        <T style={styles.error}>No pude leer las sesiones de Código. {error}</T>
      )}
      {actionError && <T style={styles.error}>{actionError}</T>}
      {sessions === null && !error && (
        <T style={styles.empty}>Leyendo las sesiones…</T>
      )}
      {sessions !== null && repos.length === 0 && !error && (
        <T style={styles.empty}>
          Todavía no hay sesiones de Código. Se arman desde el Editor en la PC.
        </T>
      )}
      {repos.map((repo) => {
        const folded = collapsed.includes(repo.workspace);
        return (
        <View key={repo.workspace || repo.name}>
          {/* La fila del repo del editor: el nombre en el acento y en negrita (tocarlo pliega sus sesiones) y su «+» a la derecha. */}
          <View style={styles.repoRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={folded ? `Mostrar sesiones de ${repo.name}` : `Ocultar sesiones de ${repo.name}`}
              accessibilityState={{ expanded: !folded }}
              hitSlop={6}
              onPress={() => toggleCollapsed(repo.workspace)}
              style={({ pressed }) => [styles.repoName, pressed && { opacity: 0.6 }]}
            >
              {folded ? (
                <IconChevronRight size={13} color={editor.repo} strokeWidth={2} />
              ) : (
                <IconChevronDown size={13} color={editor.repo} strokeWidth={2} />
              )}
              <T weight="bold" style={styles.repo} numberOfLines={1}>
                {repo.name}
              </T>
              {folded && <T style={styles.time}>{repo.sessions.length}</T>}
            </Pressable>
            {repo.workspace ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Nueva sesión en ${repo.name}`}
                hitSlop={8}
                onPress={() => onNew(repo.workspace)}
                style={({ pressed }) => [styles.repoPlus, pressed && { backgroundColor: colors.keycap }]}
              >
                <IconPlus size={15} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              </Pressable>
            ) : null}
          </View>
          {!folded &&
            pinnedFirst(repo.sessions).map((session) => (
              <SessionRow key={session.id} session={session} active={session.id === activeSessionId} onOpen={onOpen} onMenu={setMenuFor} />
            ))}
        </View>
        );
      })}
      <SessionMenu session={menuFor} onClose={() => setMenuFor(null)} onUpdate={(session, change) => void update(session, change)} />
    </ScrollView>
  );
}

/**
 * Las opciones de una sesión: fijarla arriba de su repo o archivarla. Cambiarle el nombre se hace
 * desde su título, adentro; borrarla, en la PC.
 */
function SessionMenu({
  session,
  onClose,
  onUpdate,
}: {
  session: CodeSession | null;
  onClose: () => void;
  onUpdate: (session: CodeSession, change: { pinned?: boolean; archived?: boolean }) => void;
}) {
  const pinned = session ? isPinned(session) : false;
  const actions: SheetAction[] = session
    ? [
        {
          key: "pin",
          label: pinned ? "Dejar de fijar" : "Fijar arriba",
          icon: (color) =>
            pinned ? <IconPinnedOff size={19} color={color} strokeWidth={ICON_STROKE} /> : <IconPin size={19} color={color} strokeWidth={ICON_STROKE} />,
          onPress: () => onUpdate(session, { pinned: !pinned }),
        },
        {
          key: "archive",
          label: "Archivar",
          help: "Sale de la lista. Se restaura desde la PC.",
          icon: (color) => <IconArchive size={19} color={color} strokeWidth={ICON_STROKE} />,
          onPress: () => onUpdate(session, { archived: true }),
        },
      ]
    : [];
  return <ActionSheet title={session ? session.title || "Sesión sin título" : null} actions={actions} onClose={onClose} />;
}

/** Una sesión de Código: mientras trabaja, el ícono de «trabajando» en lugar del `</>`; la abierta, marcada. */
function SessionRow({
  session,
  active,
  onOpen,
  onMenu,
}: {
  session: CodeSession;
  active: boolean;
  onOpen: (sessionId: string) => void;
  onMenu: (session: CodeSession) => void;
}) {
  const status = sessionStatus(useCodeSessionState(session.id));
  const working = status === "working";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={() => onOpen(session.id)}
      // Mantener apretado abre las opciones, igual que los tres puntos.
      onLongPress={() => onMenu(session)}
      // La sesión que se está mirando, con el mismo relleno que la charla elegida en Chat.
      style={({ pressed }) => [styles.row, active && styles.selected, pressed && { backgroundColor: colors.keycap }]}
    >
      {working ? (
        <WorkingIcon size={15} color={colors.inkSoft} />
      ) : (
        <IconCode size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      )}
      {isPinned(session) && <IconPinFilled size={11} color={colors.inkFaint} />}
      <T numberOfLines={1} style={styles.chatTitle}>
        {session.title || "Sesión sin título"}
      </T>
      {/* Lo que pide algo de la persona, a la vista en la lista (como en la barra de la PC). */}
      {status === "approval" && (
        <View accessibilityRole="image" accessibilityLabel="Espera tu aprobación">
          <IconHandStop size={15} color="#fbbf24" strokeWidth={ICON_STROKE} />
        </View>
      )}
      {status === "failed" && (
        <View accessibilityRole="image" accessibilityLabel="Falló">
          <IconAlertTriangle size={15} color={colors.danger} strokeWidth={ICON_STROKE} />
        </View>
      )}
      {status === "paused" && (
        <View accessibilityRole="image" accessibilityLabel="En pausa">
          <IconPlayerPause size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </View>
      )}
      <T style={styles.time}>{botTimeAgo(session.updated_at)}</T>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Opciones de ${session.title || "la sesión"}`}
        hitSlop={10}
        onPress={() => onMenu(session)}
        style={({ pressed }) => [styles.rowDots, pressed && { backgroundColor: colors.keycap }]}
      >
        <IconDots size={16} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
      </Pressable>
    </Pressable>
  );
}

/** El estado de la PC, como el Kernel: se lee cada vez que se abre la pestaña. */
function Row({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.keycap },
      ]}
    >
      {icon}
      <T style={{ fontSize: 15 }}>{label}</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, paddingTop: 8 },
  // Como el `Segmented` de la PC: el fondo marca la caja, la pestaña elegida va rellena.
  tabs: {
    flex: 1,
    flexDirection: "row",
    gap: 2,
    padding: 3,
    borderRadius: radius.key,
    backgroundColor: colors.field,
  },
  tab: {
    flex: 1,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.key - 3,
  },
  tabOn: { backgroundColor: colors.keycap },
  repoRow: { flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 14, paddingTop: 14, paddingBottom: 4 },
  repoName: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4 },
  repo: { flexShrink: 1, minWidth: 0, fontSize: 12.5, color: editor.repo },
  rowDots: { width: 28, height: 28, marginRight: -6, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },

  repoPlus: { width: 28, height: 28, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  list: { paddingHorizontal: 8, paddingBottom: 16 },
  section: {
    fontSize: 11.5,
    color: colors.inkFaint,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: radius.key,
  },
  // Lo elegido, con relleno sólido y sin borde, como en el escritorio.
  selected: { backgroundColor: colors.raised },
  chatTitle: { flex: 1, minWidth: 0, fontSize: 14.5 },
  time: { fontSize: 11.5, color: colors.inkFaint },
  error: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.danger,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  empty: {
    fontSize: 13,
    lineHeight: 20,
    color: colors.inkMuted,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  // El pie de cuenta del escritorio (`ProfileMenu`): avatar redondo, nombre, correo y la flecha.
  footer: { flexDirection: "row", alignItems: "center", gap: 2, marginHorizontal: 8, marginBottom: 8 },
  me: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: radius.key,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  meText: { flex: 1, minWidth: 0, gap: 1 },
  meName: { fontSize: 14.5, color: colors.inkSoft },
  meEmail: { fontSize: 12, color: colors.inkFaint },
});
