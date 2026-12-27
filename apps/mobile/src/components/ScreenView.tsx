import { useImperativeHandle, useRef, type Ref } from "react";
import { StyleSheet } from "react-native";
import { WebView } from "react-native-webview";

import { HIDE_BAR } from "../bots/screenCommands";
import { colors } from "../theme";

export interface ScreenHandle {
  /** Corre en la página del visor uno de los comandos de `screenCommands`. */
  run: (command: string) => void;
}

export interface ScreenViewProps {
  url: string;
  origin: string;
  onExpired: () => void;
  ref?: Ref<ScreenHandle>;
}

/** El visor (noVNC) por la puerta de la PC: nada de navegar a otro lado desde adentro. */
export function ScreenView({ url, origin, onExpired, ref }: ScreenViewProps) {
  const view = useRef<WebView<object>>(null);
  useImperativeHandle(ref, () => ({ run: (command) => view.current?.injectJavaScript(command) }), []);
  return (
    <WebView
      ref={view}
      source={{ uri: url }}
      style={styles.view}
      originWhitelist={[origin]}
      onShouldStartLoadWithRequest={(request) => request.url.startsWith(`${origin}/pantalla/`)}
      sharedCookiesEnabled
      injectedJavaScript={HIDE_BAR}
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      allowFileAccess={false}
      onHttpError={(event) => event.nativeEvent.statusCode === 401 && onExpired()}
    />
  );
}

const styles = StyleSheet.create({ view: { flex: 1, backgroundColor: colors.screen } });
