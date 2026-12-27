import { createElement, useState } from "react";
import { StyleSheet, View } from "react-native";

import { T } from "../../components/ui";
import { colors } from "../../theme";
import { BrowserBar } from "./BrowserBar";

/**
 * El Navegador en la vista web de la app (para probarla en la PC): un iframe, como el respaldo del
 * escritorio en un navegador común. Muchas páginas no se dejan mostrar adentro de otra; en el
 * teléfono va la WebView (`BrowserPane.tsx`), que no tiene ese límite.
 */
export function BrowserPane({ initialUrl, onUrlChange }: { initialUrl: string | null; onUrlChange: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(initialUrl);
  const [reloads, setReloads] = useState(0);
  return (
    <View style={styles.flex}>
      <BrowserBar
        url={url}
        canBack={false}
        canForward={false}
        onBack={() => undefined}
        onForward={() => undefined}
        onReload={() => setReloads((n) => n + 1)}
        onGo={(next) => {
          setUrl(next);
          onUrlChange(next);
        }}
      />
      {url ? (
        createElement("iframe", {
          key: `${url}-${reloads}`,
          src: url,
          title: "Navegador",
          sandbox: "allow-scripts allow-same-origin allow-forms allow-popups",
          style: { flex: 1, border: 0, width: "100%", background: colors.surface },
        })
      ) : (
        <T style={styles.empty}>Escribí una dirección arriba.</T>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  empty: { fontSize: 13, color: colors.inkFaint, paddingHorizontal: 16, paddingVertical: 12 },
});
