import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { AudioModule, setAudioModeAsync, useAudioPlayer, useAudioRecorder } from "expo-audio";

import { audioSource } from "../relay/audioSource";
import { transcribeRecording } from "./useDictation";
import { VOICE_RECORDING } from "./voiceRecording";
import { VoiceTalk, type TalkDeps, type VoiceStage } from "./voiceTalk";

export type { VoiceStage } from "./voiceTalk";

/**
 * La charla por voz con un bot o con Daimon (los ojos de la caja): une la grabadora y el reproductor
 * del teléfono con `VoiceTalk`, que lleva el orden.
 *
 * La respuesta se pide al host por su id (`speechPath`, `/messages/{id}/speech`): el
 * host elige la voz; la de un bot en local, y la de Daimon, es siempre la local.
 */
export function useVoiceChat({
  speechPath,
  send,
  onError,
}: {
  /** Dónde pide el host el audio de una respuesta, por su id. */
  speechPath: (replyId: string) => string;
  send: TalkDeps["send"];
  onError: TalkDeps["onError"];
}) {
  const recorder = useAudioRecorder({ ...VOICE_RECORDING, isMeteringEnabled: true });
  const player = useAudioPlayer(null);
  const [stage, setStage] = useState<VoiceStage>("off");
  const latest = useRef({ send, onError, speechPath });
  latest.current = { send, onError, speechPath };

  const talk = useMemo(
    () =>
      new VoiceTalk({
        microphone: {
          allow: async () => (await AudioModule.requestRecordingPermissionsAsync()).granted,
          prepare: async () => {
            await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
            await recorder.prepareToRecordAsync();
          },
          record: () => recorder.record(),
          level: () => recorder.getStatus().metering,
          release: async () => {
            await recorder.stop();
            return recorder.uri;
          },
        },
        player,
        source: (replyId) => audioSource(latest.current.speechPath(replyId)),
        transcribe: transcribeRecording,
        send: (text) => latest.current.send(text),
        onStage: setStage,
        onError: (message) => latest.current.onError(message),
      }),
    [player, recorder],
  );

  // Al salir de la charla con la voz abierta, se cierra.
  useEffect(() => () => talk.dispose(), [talk]);

  // Otra pantalla se abre encima sin cerrar esta: sin esto, la voz de Daimon seguía escuchando debajo de la
  // charla de un bot, y las dos usaban el micrófono.
  useFocusEffect(useCallback(() => () => talk.leave(), [talk]));
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => state === "background" && talk.leave());
    return () => subscription.remove();
  }, [talk]);

  const toggle = useCallback(() => talk.toggle(), [talk]);
  return { stage, toggle };
}
