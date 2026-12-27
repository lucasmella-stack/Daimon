import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type TextInputProps } from "react-native";
import { IconChevronLeft, IconEye, IconEyeOff, IconPencil, IconPlus, IconTrash, IconX } from "@tabler/icons-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import type { NewVaultEntry, VaultEntry } from "../../src/bots/botComputer";
import { useBots } from "../../src/bots/BotsProvider";
import { botComputerClient } from "../../src/bots/client";
import { HelpButton, HelpText } from "../../src/components/HelpHint";
import { KeyButton, T } from "../../src/components/ui";
import { colors, font, ICON_STROKE, radius } from "../../src/theme";

const EMPTY: NewVaultEntry = { name: "", site: "", user: "", secret: "" };
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * La bóveda de un bot en el teléfono: los usuarios y claves de los sitios donde entra con
 * su computadora, como en el escritorio. La clave va a la PC y no vuelve: acá se ve el nombre, y al editar, el sitio y el usuario.
 */
export default function BotVaultScreen() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const router = useRouter();
  const bots = useBots();
  const bot = [...bots.bots, ...bots.archived].find((candidate) => candidate.id === botId) ?? null;
  const [entries, setEntries] = useState<VaultEntry[] | null>(null);
  const [form, setForm] = useState<NewVaultEntry | null>(null);
  /** La que se está editando; sin ella, el formulario guarda una nueva. */
  const [editing, setEditing] = useState<VaultEntry | null>(null);
  const [shown, setShown] = useState(false);
  const [help, setHelp] = useState(false);
  /** La que se tocó para borrar: pide un segundo toque. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    botComputerClient.vault(botId).then(
      (list) => alive && setEntries(list),
      (cause: unknown) => alive && setError(messageOf(cause)),
    );
    return () => {
      alive = false;
    };
  }, [botId]);

  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const edit = (entry: VaultEntry) => {
    setRemoving(null);
    setError(null);
    setEditing(entry);
    setForm({ name: entry.name, site: entry.site, user: entry.user, secret: "" });
  };
  const close = () => {
    setForm(null);
    setEditing(null);
    setShown(false);
    setError(null);
  };
  /** Al editar, vacía es «la misma»; con otro sitio hay que escribirla de nuevo. */
  const keepsSecret = editing !== null && form?.site.trim() === editing.site;
  const ready = form !== null && !busy && form.name.trim() !== "" && form.site.trim() !== "" && (form.secret !== "" || keepsSecret);
  const save = () =>
    act(async () => {
      if (editing) {
        const saved = await botComputerClient.editInVault(botId, editing.id, form!);
        setEntries((current) => (current ?? []).map((other) => (other.id === saved.id ? saved : other)));
      } else {
        const added = await botComputerClient.addToVault(botId, form!);
        setEntries((current) => [...(current ?? []), added]);
      }
      close();
    });
  const remove = (entry: VaultEntry) =>
    act(async () => {
      await botComputerClient.removeFromVault(botId, entry.id);
      setEntries((current) => (current ?? []).filter((other) => other.id !== entry.id));
      setRemoving(null);
    });

  const field = (key: keyof NewVaultEntry, label: string, extra: TextInputProps = {}) => (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={colors.inkFaint}
      value={form![key]}
      onChangeText={(text) => setForm((current) => current && { ...current, [key]: text })}
      autoCapitalize="none"
      autoCorrect={false}
      style={styles.input}
      {...extra}
    />
  );

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.bar}>
          <KeyButton label="Volver" plain onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}>
            <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          <View style={styles.head}>
            <T weight="medium" numberOfLines={1} style={styles.title}>
              {`Bóveda de ${bot?.name ?? "su bot"}`}
            </T>
            <HelpButton label="La bóveda" open={help} onPress={() => setHelp((open) => !open)} />
          </View>
          <KeyButton label={form ? "Cancelar" : "Guardar una clave"} plain onPress={() => (form ? close() : setForm(EMPTY))}>
            {form ? (
              <IconX size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
            ) : (
              <IconPlus size={21} color={colors.ink} strokeWidth={ICON_STROKE} />
            )}
          </KeyButton>
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {help && (
            <View style={styles.help}>
              <HelpText>
                Con estas claves el bot entra solo a sus sitios, sin verlas: su computadora las escribe únicamente en la página de ese sitio. Si
                piden un código, te lo pide a vos.
              </HelpText>
            </View>
          )}
          {form && (
            <View style={styles.form}>
              {field("name", "Nombre, por ejemplo LinkedIn", { autoCapitalize: "words", autoFocus: !editing })}
              {field("site", "Sitio, por ejemplo linkedin.com", { keyboardType: "url" })}
              {field("user", "Usuario o correo", { keyboardType: "email-address", autoComplete: "off" })}
              <View>
                {field("secret", keepsSecret ? "Contraseña (vacía: la misma)" : "Contraseña", { secureTextEntry: !shown, autoComplete: "off", style: [styles.input, styles.secret] })}
                <View style={styles.eye}>
                  <KeyButton label={shown ? "Ocultar la contraseña" : "Ver la contraseña"} plain onPress={() => setShown((current) => !current)}>
                    {shown ? (
                      <IconEyeOff size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                    ) : (
                      <IconEye size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                    )}
                  </KeyButton>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !ready }}
                disabled={!ready}
                onPress={() => void save()}
                style={[styles.save, !ready && { opacity: 0.35 }]}
              >
                <T weight="bold" style={{ fontSize: 15, color: colors.surface }}>
                  {busy ? "Guardando" : "Guardar"}
                </T>
              </Pressable>
            </View>
          )}
          {error && (
            <T accessibilityRole="alert" style={styles.error}>
              {error}
            </T>
          )}
          {entries === null && !error && <T style={styles.empty}>Leyendo…</T>}
          {entries?.length === 0 && !form && <T style={styles.empty}>Todavía no hay claves. Tocá «+» para guardar la primera.</T>}
          {!editing && entries?.map((entry) => (
            <View key={entry.id} style={styles.row}>
              <T numberOfLines={1} style={styles.name}>
                {entry.name}
              </T>
              <KeyButton label={`Editar ${entry.name}`} plain onPress={() => edit(entry)}>
                <IconPencil size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              </KeyButton>
              {removing === entry.id ? (
                <Pressable accessibilityRole="button" disabled={busy} hitSlop={8} onPress={() => void remove(entry)} style={styles.confirm}>
                  <T weight="medium" style={{ fontSize: 13.5, color: colors.danger }}>
                    Borrar
                  </T>
                </Pressable>
              ) : (
                <KeyButton label={`Borrar ${entry.name}`} plain onPress={() => setRemoving(entry.id)}>
                  <IconTrash size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                </KeyButton>
              )}
            </View>
          ))}
        </ScrollView>
      </KeyboardAvoidingView>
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
  head: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1, fontSize: 15.5, color: colors.ink },
  body: { paddingHorizontal: 18, paddingBottom: 32 },
  help: { paddingTop: 10, paddingBottom: 4 },
  form: { gap: 8, paddingVertical: 14 },
  input: {
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  secret: { paddingRight: 50 },
  eye: { position: "absolute", right: 1, top: 1 },
  save: { alignItems: "center", paddingVertical: 12, borderRadius: radius.key, backgroundColor: colors.ink },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  name: { flex: 1, minWidth: 0, fontSize: 15, color: colors.ink },
  confirm: { height: 44, justifyContent: "center", paddingHorizontal: 8 },
  empty: { fontSize: 13.5, lineHeight: 20, color: colors.inkMuted, paddingVertical: 16 },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, paddingVertical: 8 },
});
