import { useEffect } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { DaimonSettings } from "../app/settingsTypes";
import { useVoice } from "./useVoice";
import type { VoiceHookResult } from "./useVoiceTypes";

/** La voz del shell, con el perfil elegido persistido en los ajustes. */
export function useShellVoice(
  settings: DaimonSettings,
  setSettings: Dispatch<SetStateAction<DaimonSettings>>,
): VoiceHookResult {
  const voice = useVoice(settings.voiceProfileId, {
    allowBargeIn: Boolean(settings.voiceBargeIn),
    // Falla cerrado: un valor raro guardado no la deja hablar.
    cloudVoiceSpeaksPrivate: settings.cloudVoiceSpeaksPrivate === true,
  });

  // Persist the active voice so the chosen profile survives reloads.
  useEffect(() => {
    const id = voice.activeProfile.id;
    setSettings((s) => (s.voiceProfileId === id ? s : { ...s, voiceProfileId: id }));
  }, [voice.activeProfile.id, setSettings]);

  return voice;
}
