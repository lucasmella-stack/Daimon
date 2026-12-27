import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { formatBytes } from "@daimon/core";
import { IconChevronLeft, IconDeviceDesktop, IconDownload, IconFile, IconFolder, IconLink, IconLock, IconPower } from "@tabler/icons-react-native";
import { Directory, File, Paths } from "expo-file-system";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { childPath, computerLabel, readableAsText, type BotFile, type ComputerStatus } from "../../src/bots/botComputer";
import { useBots } from "../../src/bots/BotsProvider";
import { botComputerClient, hostHeaders } from "../../src/bots/client";
import { KeyButton, T } from "../../src/components/ui";
import { colors, ICON_STROKE, mono, radius } from "../../src/theme";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Baja un archivo del bot a la caché del teléfono, con la llave del teléfono. */
async function fetchToCache(botId: string, path: string): Promise<File> {
  const folder = new Directory(Paths.cache, "carpeta-bot");
  if (!folder.exists) folder.create({ intermediates: true });
  const target = new File(folder, path.split("/").pop() || "archivo");
  return File.downloadFileAsync(botComputerClient.downloadUrl(botId, path), target, { headers: hostHeaders(), idempotent: true });
}

/**
 * La carpeta de un bot en el teléfono: su computadora encendida o apagada, y lo que
 * tiene en su carpeta. Una carpeta se abre; un texto chico se lee acá; cualquier archivo se guarda
 * en la carpeta del teléfono que se elija. Desde acá se va
 * a su escritorio en vivo y a su bóveda. Crear y borrar la computadora, en la PC.
 */
export default function BotFolderScreen() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const router = useRouter();
  const bots = useBots();
  const bot = [...bots.bots, ...bots.archived].find((candidate) => candidate.id === botId) ?? null;

  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [switching, setSwitching] = useState(false);
  const [dir, setDir] = useState("");
  const [files, setFiles] = useState<BotFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState<{ name: string; text: string | null } | null>(null);
  const label = computerLabel(status);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await botComputerClient.status(botId));
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [botId]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Mientras arranca, se vuelve a mirar cada dos segundos.
  useEffect(() => {
    if (status?.state !== "arrancando" && status?.state !== "creando") return;
    const timer = setTimeout(() => void refreshStatus(), 2000);
    return () => clearTimeout(timer);
  }, [status, refreshStatus]);

  useEffect(() => {
    if (!label.on) {
      setFiles(null);
      return;
    }
    let alive = true;
    setFiles(null);
    setError(null);
    botComputerClient
      .list(botId, dir)
      .then((list) => alive && setFiles(list))
      .catch((cause: unknown) => alive && setError(messageOf(cause)));
    return () => {
      alive = false;
    };
  }, [botId, dir, label.on]);

  const toggle = async () => {
    setSwitching(true);
    setError(null);
    try {
      setStatus(await (label.on ? botComputerClient.stop(botId) : botComputerClient.start(botId)));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSwitching(false);
    }
  };

  const read = async (file: BotFile) => {
    setReading({ name: file.name, text: null });
    try {
      const cached = await fetchToCache(botId, childPath(dir, file.name));
      setReading({ name: file.name, text: await cached.text() });
    } catch (cause) {
      setReading(null);
      setError(messageOf(cause));
    }
  };

  const save = async (file: BotFile) => {
    setNotice(null);
    setError(null);
    try {
      // La carpeta la elige la persona (Descargas, Documentos…); Android recuerda la última.
      const destination = await Directory.pickDirectoryAsync();
      setNotice(`Bajando ${file.name}…`);
      const cached = await fetchToCache(botId, childPath(dir, file.name));
      destination.createFile(file.name, null).write(await cached.bytes());
      cached.delete();
      setNotice(`${file.name} quedó en el teléfono.`);
    } catch (cause) {
      setNotice(null);
      // Cerrar el selector sin elegir no es un error.
      if (!/cancel/i.test(messageOf(cause))) setError(messageOf(cause));
    }
  };

  const back = () => (reading ? setReading(null) : router.canGoBack() ? router.back() : router.replace("/"));
  const crumbs = dir ? dir.split("/") : [];

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.bar}>
        <KeyButton label="Volver" plain onPress={back}>
          <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
        <T weight="medium" numberOfLines={1} style={styles.title}>
          {reading ? reading.name : `Carpeta de ${bot?.name ?? "su bot"}`}
        </T>
      </View>

      {reading ? (
        <ScrollView style={styles.flex}>
          <ScrollView horizontal contentContainerStyle={styles.code}>
            <T selectable style={styles.codeText}>
              {reading.text ?? "Leyendo…"}
            </T>
          </ScrollView>
        </ScrollView>
      ) : (
        <>
          <View style={styles.state}>
            <View style={[styles.dot, { backgroundColor: label.on ? colors.ok : colors.inkFaint }]} />
            <T style={styles.stateText}>{label.text}</T>
            {status && (status.state === "encendida" || status.state === "apagada") && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={label.on ? "Apagar su computadora" : "Encender su computadora"}
                disabled={switching}
                onPress={() => void toggle()}
                style={({ pressed }) => [styles.power, (pressed || switching) && { opacity: 0.5 }]}
              >
                <IconPower size={15} color={colors.ink} strokeWidth={ICON_STROKE} />
                <T style={styles.powerText}>{label.on ? "Apagar" : "Encender"}</T>
              </Pressable>
            )}
          </View>

          {/* Sus claves no dependen de que la computadora esté encendida. */}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: "/boveda/[bot]", params: { bot: botId } })}
            style={({ pressed }) => [styles.live, pressed && { opacity: 0.6 }]}
          >
            <IconLock size={17} color={colors.ink} strokeWidth={ICON_STROKE} />
            <T style={styles.liveText}>Bóveda de contraseñas</T>
          </Pressable>
          {label.on && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ver su escritorio en vivo"
              onPress={() => router.push({ pathname: "/escritorio/[bot]", params: { bot: botId } })}
              style={({ pressed }) => [styles.live, pressed && { opacity: 0.6 }]}
            >
              <IconDeviceDesktop size={17} color={colors.ink} strokeWidth={ICON_STROKE} />
              <T style={styles.liveText}>Ver su escritorio en vivo</T>
            </Pressable>
          )}

          {label.on && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.crumbBar} contentContainerStyle={styles.crumbs}>
              <Pressable accessibilityRole="button" onPress={() => setDir("")} hitSlop={6}>
                <T style={[styles.crumb, crumbs.length === 0 && styles.crumbHere]}>carpeta</T>
              </Pressable>
              {crumbs.map((name, index) => {
                const target = crumbs.slice(0, index + 1).join("/");
                const here = index === crumbs.length - 1;
                return (
                  <View key={target} style={styles.crumbRow}>
                    <T style={styles.crumbSep}>/</T>
                    <Pressable accessibilityRole="button" disabled={here} onPress={() => setDir(target)} hitSlop={6}>
                      <T style={[styles.crumb, here && styles.crumbHere]}>{name}</T>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          )}

          <ScrollView contentContainerStyle={styles.list}>
            {error && <T style={styles.error}>{error}</T>}
            {notice && <T style={styles.notice}>{notice}</T>}
            {label.on && files === null && !error && <T style={styles.empty}>Leyendo la carpeta…</T>}
            {files?.length === 0 && <T style={styles.empty}>Carpeta vacía.</T>}
            {files?.map((file) => {
              const link = file.type === "link" || file.type === "other";
              const path = childPath(dir, file.name);
              return (
                <View key={path} style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={link ? `${file.name}: no se abre` : file.name}
                    disabled={link}
                    onPress={() => (file.type === "dir" ? setDir(path) : readableAsText(file) ? void read(file) : void save(file))}
                    style={({ pressed }) => [styles.open, pressed && { backgroundColor: colors.edge }, link && { opacity: 0.5 }]}
                  >
                    {file.type === "dir" ? (
                      <IconFolder size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                    ) : link ? (
                      <IconLink size={17} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
                    ) : (
                      <IconFile size={17} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
                    )}
                    <T numberOfLines={1} style={styles.name}>
                      {file.name}
                    </T>
                    {file.type === "file" && <T style={styles.size}>{formatBytes(file.size)}</T>}
                  </Pressable>
                  {file.type === "file" && (
                    <KeyButton label={`Guardar ${file.name} en el teléfono`} plain onPress={() => void save(file)}>
                      <IconDownload size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                    </KeyButton>
                  )}
                </View>
              );
            })}
          </ScrollView>
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  title: { flex: 1, minWidth: 0, fontSize: 15.5, color: colors.ink },
  state: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 4 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  stateText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: colors.inkMuted },
  power: { flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 10, borderRadius: radius.key - 3, backgroundColor: colors.field },
  powerText: { fontSize: 13, color: colors.ink },
  live: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 16, marginTop: 8, paddingHorizontal: 12, height: 38, borderRadius: radius.key - 3, backgroundColor: colors.field },
  liveText: { fontSize: 13.5, color: colors.ink },
  // Sin `flexGrow: 0` un ScrollView horizontal se estira a lo alto (ver FolderPane).
  crumbBar: { flexGrow: 0, flexShrink: 0 },
  crumbs: { alignItems: "center", paddingHorizontal: 16, paddingVertical: 10, gap: 2 },
  crumbRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  crumb: { fontSize: 12.5, color: colors.inkMuted },
  crumbHere: { color: colors.ink },
  crumbSep: { fontSize: 12.5, color: colors.inkFaint, paddingHorizontal: 2 },
  list: { paddingHorizontal: 8, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center" },
  open: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.key - 3 },
  name: { flex: 1, minWidth: 0, fontSize: 13.5, color: colors.inkSoft },
  size: { fontSize: 11.5, color: colors.inkFaint },
  empty: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 16, paddingVertical: 12 },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 16, paddingVertical: 8 },
  notice: { fontSize: 12.5, lineHeight: 18, color: colors.ok, paddingHorizontal: 16, paddingVertical: 8 },
  code: { padding: 14 },
  codeText: { fontFamily: mono.regular, fontSize: 12.5, lineHeight: 19, color: colors.inkSoft },
});
