import type { Dispatch, SetStateAction } from 'react';

import type { DaimonSettings } from '../../app/settingsTypes';
import type { HealthState } from '../../hooks/useHealth';
import type { HostState } from '../../hooks/useHost';
import { LocalModelTiles } from '../providers/LocalModelTiles';
import { ApiKeySection } from '../settings/ApiKeySection';
import { TeamLimitsSection } from '../settings/TeamLimitsSection';
import { TranscriptionEngines } from '../stack/TranscriptionEngines';
import { VisionEngines } from '../stack/VisionEngines';
import { VoiceEngines, type StackVoice } from '../stack/VoiceEngines';
import { Page } from '../ui/panel';

export interface ModelsPanelProps {
  settings: DaimonSettings;
  setSettings: Dispatch<SetStateAction<DaimonSettings>>;
  host: HostState;
  health: HealthState;
  /** La voz activa y las que se pueden elegir (cajitas de Voz). */
  voice: StackVoice;
}

/**
 * Cerebro → Modelos: con qué modelo hace Daimon cada trabajo. De arriba abajo, de dónde salen los
 * modelos (los locales y si entran en este equipo, los proveedores de nube, los CLIs por
 * suscripción), con cuál habla, escucha y ve, y quién ocupa cada puesto del Equipo con sus límites.
 *
 * Hasta el 28/11 eran dos pestañas: «Agentes» (modelos, proveedores y Equipo) y «Stack» (voz,
 * transcripción y visión). Las dos elegían qué modelo hace qué, y la visión se tocaba en las dos
 *. La página no lleva título: el
 * primer grupo ya dice de qué se trata. El modelo del chat se elige en el chat.
 */
export function ModelsPanel({ settings, setSettings, host, health, voice }: ModelsPanelProps) {
  return (
    <Page>
      <LocalModelTiles />
      <ApiKeySection
        apiKeys={settings.apiKeys}
        onUpdate={(keys) => setSettings((current) => ({ ...current, apiKeys: keys }))}
        onHostSynced={host.refresh}
        // Sin el modelo local andando, «Sólo local» no es una opción del chat.
        chatRoute={{ mode: host.online ? (host.policy?.mode ?? null) : null, localReady: health.llm === 'up', onChange: host.setMode }}
        beforeTeam={
          <>
            <VoiceEngines voice={voice} health={health} />
            <TranscriptionEngines />
            <VisionEngines localModel={health.llm === 'up' ? health.llmModel : null} />
          </>
        }
      />
      {/* Los límites de una corrida son del Equipo: van debajo de él. */}
      <TeamLimitsSection />
    </Page>
  );
}
