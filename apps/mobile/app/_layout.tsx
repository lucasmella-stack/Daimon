import { JetBrainsMono_400Regular, JetBrainsMono_500Medium, JetBrainsMono_700Bold, useFonts } from "@expo-google-fonts/jetbrains-mono";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { BotsProvider } from "../src/bots/BotsProvider";
import { CodeActivityProvider } from "../src/code/CodeActivityProvider";
import { DaimonChatProvider } from "../src/daimon/DaimonChatProvider";
import { AnswerVoiceProvider } from "../src/components/AnswerVoice";
import { HelpProvider } from "../src/help/HelpProvider";
import { PairingGate } from "../src/pairing/PairingGate";
import { useThemeSync } from "../src/settings/useThemeSync";
import { colors } from "../src/theme";

// La primera pantalla es la charla de Daimon, fijada: sin esto salía del orden en que expo-router
// ordena las rutas.
export const unstable_settings = { initialRouteName: "(tabs)" };

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
    JetBrainsMono_700Bold,
    Manrope_400: require("../assets/fonts/Manrope-400.ttf"),
    Manrope_500: require("../assets/fonts/Manrope-500.ttf"),
    Manrope_700: require("../assets/fonts/Manrope-700.ttf"),
  });

  // Sin la letra cargada no se dibuja nada: un parpadeo de otra tipografía se nota más que medio segundo de fondo.
  // Si una letra no carga, se sigue con la del sistema: mejor otra letra que una pantalla vacía para siempre.
  if (fontError) console.warn("Daimon: no se pudo cargar la letra:", fontError);
  const fontsReady = fontsLoaded || fontError !== null;
  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: colors.surface }} />;

  return (
    <SafeAreaProvider>
      <StatusBar style={colors.light ? "dark" : "light"} />
      {/* Sin emparejar con la computadora, la pantalla de conectar (ver `PairingGate`). */}
      <PairingGate>
        <ThemeSync />
        <BotsProvider>
          <AnswerVoiceProvider>
            {/* Avisa cuando una sesión de Código termina y le dice a toda la app cuáles trabajan. */}
            <CodeActivityProvider>
              {/* La charla de Daimon en la raíz: el panel la usa también desde una sesión de Código. */}
              <DaimonChatProvider>
                <HelpProvider>
                  <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface }, animation: "slide_from_right" }} />
                </HelpProvider>
              </DaimonChatProvider>
            </CodeActivityProvider>
          </AnswerVoiceProvider>
        </BotsProvider>
      </PairingGate>
    </SafeAreaProvider>
  );
}

/** Sigue al tema del escritorio; vive adentro de `PairingGate` porque lo pregunta a la PC. */
function ThemeSync() {
  useThemeSync();
  return null;
}
