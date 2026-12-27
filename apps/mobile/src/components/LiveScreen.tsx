import { useEffect, useState, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { botComputerClient, currentPairing, hostUrl } from "../bots/client";
import { requireHome } from "../relay/transport";
import { colors } from "../theme";
import { ScreenView, type ScreenHandle } from "./ScreenView";
import { T } from "./ui";

const EXPIRED = "La sesión del escritorio venció: volvé a abrirlo.";

/**
 * La pantalla en vivo de la computadora de un bot: pide un pase a la PC y abre su visor. `mode` es
 * quién la usa: al cambiar se pide otro pase, porque el control va en el pase. `still` la deja de
 * muestra (el cartel de la charla): se ve, pero los toques son del cartel.
 */
export function LiveScreen({
  botId,
  mode,
  still = false,
  screen,
}: {
  botId: string;
  mode: "bot" | "persona";
  still?: boolean;
  /** Para escribirle o acercarla desde afuera. */
  screen?: Ref<ScreenHandle>;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setUrl(null);
    setNotice(null);
    requireHome(currentPairing(), "El escritorio")
      .then(() => botComputerClient.screenPass(botId))
      .then((path) => alive && setUrl(`${hostUrl()}${path}`))
      .catch((cause: unknown) => alive && setNotice(cause instanceof Error ? cause.message : String(cause)));
    return () => {
      alive = false;
    };
  }, [botId, mode]);

  return (
    <View style={styles.screen} pointerEvents={still ? "none" : "auto"}>
      {url && !notice ? (
        <ScreenView ref={screen} url={url} origin={hostUrl()} onExpired={() => setNotice(EXPIRED)} />
      ) : (
        <T style={styles.notice}>{notice ?? "Abriendo su escritorio…"}</T>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // La pantalla del monitor: siempre oscura, como el escritorio de la PC; por eso su texto es claro.
  screen: { flex: 1, justifyContent: "center", backgroundColor: colors.screen },
  notice: { fontSize: 13, lineHeight: 19, color: "#b8b8b4", textAlign: "center", paddingHorizontal: 24 },
});
