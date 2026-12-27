import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { WebViewNavigation } from "react-native-webview";
import { WebView, type WebViewHandle } from "../../components/webView";

import { T } from "../../components/ui";
import { colors } from "../../theme";
import { BrowserBar } from "./BrowserBar";

/**
 * El Navegador de la sesión en el teléfono: un navegador
 * dentro de la app, como el panel del escritorio. No pasa por la PC: abre la página desde el teléfono.
 * Recuerda la última página mientras la sesión está abierta.
 */
export function BrowserPane({ initialUrl, onUrlChange }: { initialUrl: string | null; onUrlChange: (url: string) => void }) {
  const web = useRef<WebViewHandle | null>(null);
  const [url, setUrl] = useState<string | null>(initialUrl);
  const [nav, setNav] = useState({ canBack: false, canForward: false });

  const onNavigation = (state: WebViewNavigation) => {
    setNav({ canBack: state.canGoBack, canForward: state.canGoForward });
    if (state.url && state.url !== url) {
      setUrl(state.url);
      onUrlChange(state.url);
    }
  };

  return (
    <View style={styles.flex}>
      <BrowserBar
        url={url}
        canBack={nav.canBack}
        canForward={nav.canForward}
        onBack={() => web.current?.goBack()}
        onForward={() => web.current?.goForward()}
        onReload={() => web.current?.reload()}
        onGo={(next) => {
          setUrl(next);
          onUrlChange(next);
        }}
      />
      {url ? (
        <WebView
          ref={web}
          source={{ uri: url }}
          onNavigationStateChange={onNavigation}
          // Sólo http y https: un enlace a otra app o a un archivo no se abre adentro.
          originWhitelist={["http://*", "https://*"]}
          setSupportMultipleWindows={false}
          style={styles.web}
        />
      ) : (
        <T style={styles.empty}>Escribí una dirección arriba.</T>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  web: { flex: 1, backgroundColor: colors.surface },
  empty: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 16, paddingVertical: 12 },
});
