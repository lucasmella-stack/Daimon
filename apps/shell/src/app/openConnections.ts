import { setBrainTab } from '../hooks/useBrainTab';

/** App escucha este evento y muestra el Cerebro: la pestaña ya quedó en Conexiones. */
export const OPEN_CONNECTIONS_EVENT = 'daimon:open-connections';

/** Lleva a Cerebro → Conexiones desde cualquier lado (el «Conectar» de la barra de un bot). */
export function openConnections(): void {
  setBrainTab('connectors');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT));
}
