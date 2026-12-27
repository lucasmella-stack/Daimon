import type { ComponentProps, ForwardRefExoticComponent, RefAttributes } from "react";
import { WebView as RNWebView } from "react-native-webview";

/**
 * Lo que se le pide a una WebView por su ref. react-native-webview 14 (Expo 58) dejó de tipar la ref:
 * la declaración genérica no la acepta y la de Android la da como `unknown`. Los métodos siguen
 * siendo los mismos comandos nativos de siempre.
 */
export interface WebViewHandle {
  goBack(): void;
  goForward(): void;
  reload(): void;
  postMessage(data: string): void;
  injectJavaScript(script: string): void;
}

type Props = ComponentProps<typeof RNWebView>;

/** La WebView de siempre, con la ref tipada. */
export const WebView = RNWebView as unknown as ForwardRefExoticComponent<Props & RefAttributes<WebViewHandle>>;
