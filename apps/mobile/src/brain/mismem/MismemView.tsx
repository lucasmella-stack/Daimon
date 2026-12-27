import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

import { currentPairing, hostUrl, openMismemPass } from "../../bots/client";
import { requireHome } from "../../relay/transport";
import { T } from "../../components/ui";
import { colors } from "../../theme";
import { direccionDeMismem } from "./tema";

/**
 * misMEM en el teléfono: la interfaz del
 * servidor de memoria, la misma del escritorio, por la puerta. Se pide un pase de un solo uso con la
 * llave del teléfono; la puerta lo canjea por una cookie corta que sólo sirve para leer misMEM. Olvidar
 * (borrar) queda en la PC: el botón no aparece y la puerta no lo deja pasar.
 */
export function MismemView() {
  const [url, setUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    requireHome(currentPairing(), "misMEM")
      .then(() => openMismemPass())
      .then((pase) => {
        if (!alive) return;
        if (!pase) setNotice("misMEM se abre en el teléfono emparejado con la PC.");
        else setUrl(direccionDeMismem(hostUrl(), pase.path, colors.light));
      })
      .catch((cause: unknown) => alive && setNotice(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      alive = false;
    };
  }, []);

  if (notice) return <T style={styles.notice}>{notice}</T>;
  if (!url) return <T style={styles.notice}>Abriendo misMEM…</T>;
  const origin = hostUrl();
  return (
    <View style={styles.flex}>
      <WebView
        source={{ uri: url }}
        style={styles.flex}
        // Sólo misMEM, en la puerta de la PC: nada de navegar a otro lado desde adentro.
        originWhitelist={[origin]}
        onShouldStartLoadWithRequest={(request) => request.url.startsWith(`${origin}/viewer`) || request.url.startsWith(`${origin}/api/`)}
        sharedCookiesEnabled
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        onHttpError={(event) => event.nativeEvent.statusCode === 401 && setNotice("La sesión de misMEM venció: volvé a abrirla desde el menú.")}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.surface },
  notice: { fontSize: 14, lineHeight: 21, color: colors.inkMuted, padding: 20 },
});
