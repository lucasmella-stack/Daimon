import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { nextPtyRetryMs, PTY_RETRY_FIRST_MS } from "@daimon/core";
import { IconPlus, IconX } from "@tabler/icons-react-native";

import { codeClient } from "../bots/client";
import { T } from "../components/ui";
import { colors, editor, font, ICON_STROKE, mono, radius } from "../theme";
import { buildTerminalPage, type TerminalPageMessage } from "./terminal/terminalPage";
import { TerminalSurface, type TerminalSurfaceHandle } from "./terminal/TerminalSurface";

/**
 * La Terminal de la sesión: una consola real en la copia de la
 * sesión, con xterm.js, la misma terminal y los mismos colores que el escritorio, y su mismo encabezado
 * (`TerminalView`): «Terminal», las pestañas con el nombre de la carpeta, el +, Limpiar y la ×. Con el
 * dedo se recorre el historial; manteniéndolo apretado se selecciona el texto. Si la conexión se corta
 * retoma sola desde el último byte que llegó, y cerrar el panel no cierra la consola.
 */
export function TerminalPane({ sessionId, folder, onClose }: { sessionId: string; folder: string; onClose: () => void }) {
  const [consoles, setConsoles] = useState<string[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const pageSize = useRef({ cols: 80, rows: 24 });
  const clearActive = useRef<(() => void) | null>(null);

  // Las consolas que ya estaban abiertas en la sesión: se vuelve a la primera.
  useEffect(() => {
    let alive = true;
    codeClient
      .listPty(sessionId)
      .then((ids) => {
        if (!alive) return;
        setConsoles(ids);
        setActive((current) => current ?? ids[0] ?? null);
      })
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      alive = false;
    };
  }, [sessionId]);

  const openNew = useCallback(async () => {
    if (opening) return;
    setOpening(true);
    setError(null);
    try {
      const id = await codeClient.openPty(sessionId, pageSize.current.cols, pageSize.current.rows);
      setConsoles((list) => [...(list ?? []), id]);
      setActive(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setOpening(false);
    }
  }, [opening, sessionId]);

  // Sin ninguna abierta, se abre una apenas se sabe el tamaño de la pantalla.
  const autoOpened = useRef(false);
  const onPageSize = useCallback(
    (cols: number, rows: number) => {
      pageSize.current = { cols, rows };
      if (consoles !== null && consoles.length === 0 && !autoOpened.current) {
        autoOpened.current = true;
        void openNew();
      }
    },
    [consoles, openNew],
  );

  const close = async (id: string) => {
    try {
      await codeClient.closePty(sessionId, id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    const rest = (consoles ?? []).filter((item) => item !== id);
    setConsoles(rest);
    setActive(rest.at(-1) ?? null);
  };

  return (
    <View style={styles.flex}>
      {/* El encabezado de la terminal del escritorio: el nombre del panel, las pestañas (la elegida con
          relleno sólido; su × sólo con más de una), el +, Limpiar y la × que cierra el panel. */}
      <View style={styles.header}>
        <T style={styles.title}>Terminal</T>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabScroll} contentContainerStyle={styles.tabRow}>
          {(consoles ?? []).map((id, index) => {
            const on = id === active;
            const label = index === 0 ? folder : `${folder} ${index + 1}`;
            return (
              <View key={id} style={[styles.tab, on && styles.tabOn]}>
                <Pressable accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setActive(id)} hitSlop={4}>
                  <T numberOfLines={1} style={[styles.tabText, on && { color: colors.ink }]}>
                    {label}
                  </T>
                </Pressable>
                {(consoles?.length ?? 0) > 1 && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Cerrar ${label}`} onPress={() => void close(id)} hitSlop={8}>
                    <IconX size={11} color={on ? colors.inkSoft : colors.inkFaint} strokeWidth={2} />
                  </Pressable>
                )}
              </View>
            );
          })}
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Nueva terminal"
          disabled={opening}
          onPress={() => void openNew()}
          hitSlop={6}
          style={({ pressed }) => [styles.plus, pressed && { backgroundColor: colors.edge }]}
        >
          <IconPlus size={16} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Pressable>
        <View style={styles.flex} />
        <Pressable accessibilityRole="button" onPress={() => clearActive.current?.()} hitSlop={6}>
          <T style={styles.clear}>Limpiar</T>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Cerrar Terminal" onPress={onClose} hitSlop={8} style={styles.closePane}>
          <IconX size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Pressable>
      </View>
      {error && (
        <T style={styles.error} onPress={() => setError(null)}>
          {error}
        </T>
      )}
      {active ? (
        <Console
          key={active}
          sessionId={sessionId}
          ptyId={active}
          onPageSize={onPageSize}
          onReopen={() => void openNew()}
          registerClear={(clear) => {
            clearActive.current = clear;
          }}
        />
      ) : (
        <SizeProbe onPageSize={onPageSize} empty={consoles !== null && consoles.length > 0 ? null : "Abriendo una consola…"} />
      )}
    </View>
  );
}

/** Sin consola todavía: la misma página, sólo para saber cuántas columnas y filas entran. */
function SizeProbe({ onPageSize, empty }: { onPageSize: (cols: number, rows: number) => void; empty: string | null }) {
  const html = useMemo(() => buildTerminalPage(editor.chatBg), []);
  return (
    <View style={styles.flex}>
      <TerminalSurface html={html} onMessage={(message) => message.t === "ready" && onPageSize(message.cols, message.rows)} />
      {empty && <T style={styles.overlay}>{empty}</T>}
    </View>
  );
}

/** Una consola: transmite su salida a xterm, manda lo que se tipea y retoma si se corta. */
function Console({
  sessionId,
  ptyId,
  onPageSize,
  onReopen,
  registerClear,
}: {
  sessionId: string;
  ptyId: string;
  onPageSize: (cols: number, rows: number) => void;
  onReopen: () => void;
  /** Le pasa al encabezado cómo limpiar esta consola (su «Limpiar»). */
  registerClear: (clear: () => void) => void;
}) {
  const surface = useRef<TerminalSurfaceHandle | null>(null);
  const html = useMemo(() => buildTerminalPage(editor.chatBg), []);
  const [ready, setReady] = useState(false);
  const [exit, setExit] = useState<number | null | undefined>(undefined);
  // Mantener apretado: el texto de la terminal con la selección del teléfono, para copiar.
  const [selecting, setSelecting] = useState<string | null>(null);
  useEffect(() => registerClear(() => surface.current?.post({ t: "clear" })), [registerClear]);
  // Lo que se tipea sale en orden: cada envío espera al anterior.
  const sending = useRef<Promise<void>>(Promise.resolve());
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = useCallback(
    (data: string) => {
      sending.current = sending.current
        .then(() => codeClient.sendPty(sessionId, ptyId, data))
        .catch((cause: unknown) => console.warn("Daimon: no llegó a la consola:", cause));
    },
    [ptyId, sessionId],
  );

  // La salida en vivo: desde el byte 0 (el host guarda lo último), y si se corta, desde donde quedó.
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    let offset = 0;
    let finished = false;
    let retryMs = PTY_RETRY_FIRST_MS;
    const loop = async () => {
      while (!abort.signal.aborted && !finished) {
        try {
          await codeClient.streamPty(
            sessionId,
            ptyId,
            offset,
            (event) => {
              if (event.type === "data") {
                surface.current?.post({ t: "write", b64: event.b64 });
                offset = event.end;
                retryMs = PTY_RETRY_FIRST_MS;
              } else {
                finished = true;
                setExit(event.code);
              }
            },
            abort.signal,
          );
        } catch (cause) {
          if (abort.signal.aborted) return;
          // La consola ya no está (se cerró por inactividad o desde otro lado): se dice.
          if (cause instanceof Error && /ya no está|404/.test(cause.message)) {
            setExit(null);
            return;
          }
        }
        // Si se corta, la misma espera creciente que el escritorio: sin red no se reintenta cada segundo.
        if (!finished && !abort.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, retryMs));
          retryMs = nextPtyRetryMs(retryMs);
        }
      }
    };
    void loop();
    return () => abort.abort();
  }, [ptyId, ready, sessionId]);

  // Si el tamaño no llega, la consola sigue andando con el anterior: se avisa, no se corta.
  const resize = (cols: number, rows: number) => {
    codeClient.resizePty(sessionId, ptyId, cols, rows).catch((cause: unknown) => console.warn("Daimon: la consola no tomó el tamaño:", cause));
  };

  const onMessage = (message: TerminalPageMessage) => {
    if (message.t === "ready") {
      onPageSize(message.cols, message.rows);
      resize(message.cols, message.rows);
      setReady(true);
    } else if (message.t === "input") {
      send(message.d);
    } else if (message.t === "text") {
      setSelecting(message.text);
    } else if (message.t === "resize") {
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
      resizeTimer.current = setTimeout(() => {
        resize(message.cols, message.rows);
      }, 150);
    }
  };

  return (
    <View style={styles.flex}>
      <View style={styles.flex}>
        <TerminalSurface ref={surface} html={html} onMessage={onMessage} />
        {exit !== undefined && (
          <View style={styles.ended}>
            <T style={styles.endedText}>{exit === null ? "Esta consola ya no está." : `La consola terminó (código ${exit}).`}</T>
            <Pressable accessibilityRole="button" onPress={onReopen} style={({ pressed }) => [styles.reopen, pressed && { opacity: 0.7 }]}>
              <T weight="bold" style={styles.reopenText}>
                Abrir otra
              </T>
            </Pressable>
          </View>
        )}
      </View>
      {selecting !== null && (
        <View style={styles.select}>
          <View style={styles.selectBar}>
            <T style={styles.selectHint}>Mantené apretado para seleccionar y copiar</T>
            <Pressable accessibilityRole="button" onPress={() => setSelecting(null)} style={({ pressed }) => [styles.reopen, pressed && { opacity: 0.7 }]}>
              <T weight="bold" style={styles.reopenText}>
                Listo
              </T>
            </Pressable>
          </View>
          <ScrollView style={styles.flex} contentContainerStyle={styles.selectBody} ref={(view) => view?.scrollToEnd({ animated: false })}>
            <T selectable style={styles.selectText}>
              {selecting}
            </T>
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 14, paddingRight: 8, paddingVertical: 6 },
  title: { fontSize: 14.5, color: colors.ink, marginRight: 4 },
  tabScroll: { flexGrow: 0, flexShrink: 1 },
  tabRow: { gap: 2, alignItems: "center" },
  tab: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 170, paddingHorizontal: 9, height: 30, borderRadius: radius.key - 3 },
  tabOn: { backgroundColor: colors.keycap },
  tabText: { flexShrink: 1, fontSize: 13.5, color: colors.inkMuted },
  plus: { width: 30, height: 30, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  clear: { fontSize: 11.5, color: colors.inkMuted, paddingHorizontal: 4 },
  closePane: { width: 30, height: 30, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  error: { fontSize: 12.5, color: colors.danger, paddingHorizontal: 14, paddingVertical: 6 },
  overlay: { position: "absolute", top: 12, left: 14, fontSize: 12.5, color: colors.inkFaint },
  ended: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderRadius: radius.key,
    backgroundColor: colors.raised,
  },
  endedText: { flex: 1, fontSize: 12.5, color: colors.inkSoft },
  reopen: { paddingHorizontal: 12, height: 30, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink },
  reopenText: { fontSize: 12.5, color: colors.surface },
  select: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: editor.chatBg },
  selectBar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: colors.raised },
  selectHint: { flex: 1, fontSize: 12, color: colors.inkMuted },
  selectBody: { padding: 12 },
  selectText: { fontFamily: mono.regular, fontSize: 12.5, lineHeight: 18, color: colors.inkSoft },
});
