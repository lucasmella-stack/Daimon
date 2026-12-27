import { forwardRef, useImperativeHandle, useRef } from "react";
import { StyleSheet } from "react-native";
import { WebView, type WebViewHandle } from "../../components/webView";

import type { TerminalAppMessage, TerminalPageMessage } from "./terminalPage";

export interface TerminalSurfaceHandle {
  post: (message: TerminalAppMessage) => void;
}

/**
 * La página de xterm en el teléfono: una WebView con la página armada en la app (no baja nada de
 * internet). Lo que la página manda llega por `onMessage`; lo de la app entra con `post`.
 */
export const TerminalSurface = forwardRef<TerminalSurfaceHandle, { html: string; onMessage: (message: TerminalPageMessage) => void }>(
  function TerminalSurface({ html, onMessage }, ref) {
    const web = useRef<WebViewHandle | null>(null);
    useImperativeHandle(ref, () => ({ post: (message) => web.current?.postMessage(JSON.stringify(message)) }), []);
    return (
      <WebView
        ref={web}
        source={{ html }}
        originWhitelist={["about:blank"]}
        onMessage={(event) => {
          try {
            onMessage(JSON.parse(event.nativeEvent.data) as TerminalPageMessage);
          } catch {
            // Un mensaje que no es de la terminal no se procesa.
          }
        }}
        // El teclado del teléfono abre al tocar la terminal (xterm enfoca su campo oculto).
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        bounces={false}
        overScrollMode="never"
        style={styles.web}
      />
    );
  },
);

const styles = StyleSheet.create({ web: { flex: 1, backgroundColor: "transparent" } });
