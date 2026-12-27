import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import Constants from "expo-constants";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { setHostPairing, settingsClient, syncStandby } from "../bots/client";
import { normalizeShared } from "../settings/normalizeShared";
import { SHARED_IDS } from "../settings/sharedIds";
import { applySharedTheme } from "../settings/useThemeSync";
import { anotarApertura, tomarApertura } from "./aperturaStore";
import { etapaAlArrancar, type Stage } from "./etapas";
import { HelpButton, HelpText } from "../components/HelpHint";
import { T } from "../components/ui";
import { HoloApertura, HoloVisor } from "./Holo";
import { HOLO_MS, holoStep, type HoloPhase } from "./hologram";
import { ReportKey } from "../report/ReportSheet";
import { colors, font, radius } from "../theme";
import {
  PAIRING_NEEDED,
  clearPairing,
  loadPairing,
  parsePairingQr,
  parsePastedPairing,
  redeemQr,
  savePairing,
  type Pairing,
  type PairingQr,
} from "./pairing";


/**
 * Sin emparejar, el teléfono muestra la pantalla de conectar en vez de la app. Si la
 * computadora quita este teléfono, el primer pedido que rebota lo trae de vuelta acá.
 */
export function PairingGate({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<Stage>(PAIRING_NEEDED ? "loading" : "paired");
  const [notice, setNotice] = useState<string | null>(null);

  const unpaired = useCallback(() => {
    setHostPairing(null, null);
    void clearPairing();
    setNotice("En la computadora quitaron este teléfono. Volvé a conectarlo.");
    setStage("unpaired");
  }, []);

  useEffect(() => {
    if (!PAIRING_NEEDED) return;
    loadPairing()
      .then((saved) => {
        if (saved) setHostPairing(saved, unpaired);
        setStage(etapaAlArrancar({ emparejado: Boolean(saved), aperturaPendiente: tomarApertura() }));
      })
      .catch((cause: unknown) => {
        // Sin poder leer el emparejamiento guardado se vuelve a emparejar, pero que quede por qué.
        console.warn("Daimon: no se pudo leer el emparejamiento guardado:", cause);
        setStage("unpaired");
      });
  }, [unpaired]);

  // Con la PC a mano, el teléfono se enlaza solo con el servidor que contesta cuando está apagada.
  useEffect(() => {
    if (!PAIRING_NEEDED || stage !== "paired") return;
    const sync = () => void syncStandby().catch((cause: unknown) => console.warn("Daimon: no se pudo enlazar el servidor:", cause));
    sync();
    const subscription = AppState.addEventListener("change", (state) => state === "active" && sync());
    return () => subscription.remove();
  }, [stage]);

  const paired = useCallback(
    (pairing: Pairing) => {
      setHostPairing(pairing, unpaired);
      setNotice(null);
      // Recién emparejado, la app se abre del centro hacia afuera; al arrancar ya emparejado, no.
      // Si el tema de la PC no es el de este arranque, la app recarga ANTES y la apertura queda
      // anotada para después: recargar en el medio la cortaba (13/12).
      settingsClient
        .fetch()
        .then((document) => {
          anotarApertura();
          if (applySharedTheme(normalizeShared(document.settings, SHARED_IDS))) return;
          tomarApertura();
          setStage("opening");
        })
        .catch((cause: unknown) => {
          console.warn("Daimon: no se pudo leer el tema de la PC al emparejar:", cause);
          tomarApertura();
          setStage("opening");
        });
    },
    [unpaired],
  );
  const opened = useCallback(() => setStage("paired"), []);

  if (stage === "loading") return <View style={{ flex: 1, backgroundColor: colors.surface }} />;
  if (stage === "unpaired") return <ConnectScreen notice={notice} onPaired={paired} />;
  // La app queda en el mismo lugar del árbol al terminar la apertura: si no, se rearmaba y la
  // charla volvía a cargar («Abriendo la última charla…», 13/12).
  return (
    <View style={{ flex: 1 }}>
      {children}
      {stage === "opening" ? <HoloApertura onDone={opened} /> : null}
    </View>
  );
}

function ConnectScreen({ notice, onPaired }: { notice: string | null; onPaired: (pairing: Pairing) => void }) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [fase, setFase] = useState<HoloPhase>("visor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // La cámara lee el mismo QR muchas veces por segundo: se atiende el primero.
  const handled = useRef(false);

  // Sin la pantalla de la computadora delante (lejos de casa): el mismo código, pegado como texto.
  const [pasted, setPasted] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [help, setHelp] = useState(false);

  const onScan = ({ data }: BarcodeScanningResult) => {
    if (handled.current) return;
    const qr = parsePairingQr(data);
    if (!qr) {
      setError("Ese código no es el de Daimon. Escaneá el que muestra la computadora.");
      return;
    }
    setFase((f) => holoStep(f, "leido"));
    void connect(qr);
  };

  const onPaste = () => {
    if (handled.current) return;
    const qr = parsePastedPairing(pasted);
    if (!qr) {
      setError("Ese texto no es el código de Daimon. Pegalo entero, desde la llave que abre hasta la que cierra.");
      return;
    }
    void connect(qr);
  };

  const connect = async (qr: PairingQr) => {
    handled.current = true;
    setBusy(true);
    setError(null);
    try {
      // El holograma se ve formado aunque la conexión tarde menos.
      const [pairing] = await Promise.all([
        redeemQr(qr, Constants.deviceName ?? "Teléfono"),
        scanning ? new Promise((done) => setTimeout(done, HOLO_MS.formar)) : null,
      ]);
      await savePairing(pairing);
      setFase((f) => holoStep(f, "conectado"));
      onPaired(pairing);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      handled.current = false;
      setFase((f) => holoStep(f, "fallo"));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setError(null);
    const granted = permission?.granted || (await requestPermission()).granted;
    if (!granted) {
      setError("Sin la cámara no puedo leer el código. Dale permiso en los ajustes del teléfono.");
      return;
    }
    handled.current = false;
    setFase("visor");
    setScanning(true);
  };

  // Escaneando sólo se ve el visor, a pantalla completa.
  if (scanning) {
    return (
      <HoloVisor
        formando={fase !== "visor"}
        error={error}
        onClose={() => {
          handled.current = false;
          setScanning(false);
        }}
        camara={
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={busy ? undefined : onScan}
          />
        }
      />
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface }}
      contentContainerStyle={[styles.screen, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.head}>
        <T weight="bold" style={styles.title}>
          Conectar
        </T>
        <HelpButton label="Conectar" open={help} onPress={() => setHelp((v) => !v)} />
        {/* Quien no logra conectar es quien más necesita contarlo: no hace falta la PC. */}
        <View style={styles.report}>
          <ReportKey />
        </View>
      </View>
      {help && (
        <HelpText>
          En la computadora, abajo a la izquierda, tocá tu nombre y «Conectar el teléfono»: muestra un QR y un link. Escaneá el QR o
          pegá el link acá. Con Tailscale prendido en el teléfono, también funciona lejos de casa.
        </HelpText>
      )}
      {notice && <T style={styles.notice}>{notice}</T>}

      <View style={styles.buttons}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Conectar con el QR"
          onPress={() => void start()}
          style={({ pressed }) => [styles.button, styles.half, pressed && { opacity: 0.7 }]}
        >
          <T weight="bold" style={styles.buttonText}>
            QR
          </T>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Conectar con el link"
          accessibilityState={{ expanded: linkOpen }}
          onPress={() => setLinkOpen((v) => !v)}
          style={({ pressed }) => [styles.second, styles.half, pressed && { opacity: 0.7 }]}
        >
          <T weight="medium" style={{ fontSize: 15 }}>
            Link
          </T>
        </Pressable>
      </View>

      {linkOpen && (
        <View style={styles.paste}>
          <TextInput
            value={pasted}
            onChangeText={setPasted}
            editable={!busy}
            multiline
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Pegar el link"
            placeholderTextColor={colors.inkFaint}
            accessibilityLabel="Pegar el link"
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy || !pasted.trim() }}
            disabled={busy || !pasted.trim()}
            onPress={onPaste}
            style={({ pressed }) => [styles.second, (pressed || busy || !pasted.trim()) && { opacity: 0.5 }]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={colors.ink} />
            ) : (
              <T weight="medium" style={{ fontSize: 15 }}>
                Conectar
              </T>
            )}
          </Pressable>
        </View>
      )}

      {error && <T style={styles.error}>{error}</T>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  report: { marginLeft: "auto" },
  screen: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 24, gap: 20 },
  paste: { gap: 10 },
  buttons: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
  input: {
    minHeight: 72,
    padding: 12,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 13,
    textAlignVertical: "top",
  },
  second: {
    alignSelf: "stretch",
    alignItems: "center",
    paddingVertical: 14,
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: colors.ink, fontSize: 22 },
  notice: { color: colors.danger, fontSize: 14, lineHeight: 21 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
  button: {
    alignSelf: "stretch",
    alignItems: "center",
    paddingVertical: 14,
    borderRadius: radius.key,
    backgroundColor: colors.ink,
  },
  buttonText: { color: colors.surface, fontSize: 15 },
});
