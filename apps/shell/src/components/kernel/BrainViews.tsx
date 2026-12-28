import type { Dispatch, SetStateAction } from 'react';

import type { DaimonSettings } from '../../app/settingsTypes';
import type { HarbandStatus } from '../../harband/types';
import type { HealthState } from '../../hooks/useHealth';
import type { HostState } from '../../hooks/useHost';
import type { ModelSelectionApi } from '../../hooks/useModelSelection';
import { useBrainTab } from '../../hooks/useBrainTab';
import { MisMemFrame } from '../memory/MisMemFrame';
import { KernelPanel } from './KernelPanel';
import { ModelsPanel } from './ModelsPanel';
import type { StackVoice } from '../stack/VoiceEngines';
import type { ConnectorId } from '../../app/connectors';
import { BrowserCookiesSection } from '../settings/BrowserCookiesSection';
import { BotServersSection } from '../settings/BotServersSection';
import { ConnectorsSection } from '../settings/ConnectorsSection';
import { ClaudeConnectors } from '../settings/ClaudeConnectors';
import { MailSection } from '../settings/MailSection';
import { RemoteSection } from '../settings/RemoteSection';
import { GroupStyleContext } from '../ui/groupStyle';
import { Page } from '../ui/panel';

export interface BrainViewsProps {
  settings: DaimonSettings;
  setSettings: Dispatch<SetStateAction<DaimonSettings>>;
  health: HealthState;
  harband: HarbandStatus;
  host: HostState;
  models: ModelSelectionApi;
  voice: StackVoice;
  /** El complemento que se eligió en el `+` del editor. */
  connectorFocus?: ConnectorId | null;
}

/** El Cerebro entero: la pestaña elegida, sin tarjetas (sólo divisorias). */
export function BrainViews(props: BrainViewsProps) {
  return (
    <GroupStyleContext.Provider value="flat">
      <BrainView {...props} />
    </GroupStyleContext.Provider>
  );
}

/**
 * Qué panel del Cerebro se dibuja.
 *
 * Existe para que la pestaña se lea con un hook en un componente propio: la
 * vista del shell tiene returns tempranos y no puede llamar `useBrainTab`
 * dentro de una rama.
 *
 * El `switch` enumera cada miembro de `BrainTab` explícitamente y el
 * `default` asigna `tab` a `never`: si alguien agrega una pestaña nueva al
 * tipo sin sumar su `case` acá, el typecheck falla en ese `default` en vez
 * de dejar la pestaña nueva caer en silencio sobre el panel del kernel.
 */
function BrainView(props: BrainViewsProps) {
  const tab = useBrainTab();

  switch (tab) {
    case 'kernel':
      return <KernelPanel host={props.host} />;
    // Modelos: de dónde salen (locales, proveedores), con cuál habla, escucha y ve, y el Equipo.
    // Hasta el 28/11 eran dos pestañas, «Agentes» y «Stack».
    case 'models':
      return (
        <ModelsPanel
          settings={props.settings}
          setSettings={props.setSettings}
          host={props.host}
          health={props.health}
          voice={props.voice}
        />
      );
    // misMEM se dibuja a sangre: sus divisorias llegan al borde, así que no
    // puede colgar de `KernelPanel`, que padea a sus sub-vistas.
    case 'memory':
      return <MisMemFrame />;
    case 'connectors':
      return (
        <Page>
          {/* El correo va arriba: es lo que se conecta primero; los demás complementos siguen abajo. */}
          <MailSection />
          <ClaudeConnectors />
          <ConnectorsSection focus={props.connectorFocus ?? null} />
          {/* Tus sesiones del navegador dentro del de Daimon (paso 3, 26/11). */}
          <BrowserCookiesSection />
          {/* Dónde viven las computadoras de los bots: esta compu o un servidor tuyo por SSH (paso 3, 26/11). */}
          <BotServersSection />
          {/* Usar Daimon desde otro dispositivo: queda acá hasta desarrollarlo. */}
          <RemoteSection />
        </Page>
      );
    default: {
      const exhaustive: never = tab;
      return exhaustive;
    }
  }
}
