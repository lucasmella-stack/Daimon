/**
 * Los proveedores de modelos que Daimon sabe conectar y los CLIs por
 * suscripción, con su logo (`public/providers/`, de @lobehub/icons-static-svg,
 * MIT — ver NOTICE.md). Los ids son los que entiende el host.
 */
import type { ProviderConnection } from "../providerConnectionsApi";

// El catálogo y su estado viven en el core: el Agentes del teléfono los muestra igual.
export {
  API_PROVIDERS,
  connectionsOf,
  providerModelCount,
  providerTileState,
  SUBSCRIPTION_CLIS,
  TEAM_CLIS,
  type ProviderInfo,
  type ProviderTileState,
} from "@daimon/core";
import { API_PROVIDERS, connectionsOf, type ProviderInfo } from "@daimon/core";

/** Sin acentos ni mayúsculas, para que "zai" encuentre "Z.ai" y "hugging" a "Hugging Face". */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * Los proveedores que muestra la grilla: los que coinciden con la búsqueda (por
 * nombre o id), con los conectados primero y el resto en el orden del catálogo.
 */
export function visibleProviders(query: string, connections: ProviderConnection[]): ProviderInfo[] {
  const wanted = plain(query);
  const all = [...API_PROVIDERS, ...ownTiles(connections)];
  const matches = all.filter((p) => !wanted || plain(p.name).includes(wanted) || plain(p.id).includes(wanted));
  const connected = (p: ProviderInfo) => tileConnections(p.id, connections).length > 0;
  return [...matches.filter(connected), ...matches.filter((p) => !connected(p))];
}

/** El id de la cajita propia de una conexión personalizada. */
const OWN = "conn:";

/**
 * Cada conexión de un proveedor que no está en el catálogo (AI/ML conectada desde la Charla,
 * SubQ) tiene su propia cajita con su nombre: antes caían todas adentro de Personalizado
 *. Sin logo: se dibuja el enchufe.
 */
function ownTiles(connections: ProviderConnection[]): ProviderInfo[] {
  return connectionsOf("custom", connections).map((c) => ({ id: `${OWN}${c.id}`, name: c.label }));
}

/** ¿Es la cajita propia de una conexión (y no un proveedor del catálogo)? */
export function isOwnTile(providerId: string): boolean {
  return providerId.startsWith(OWN);
}

/** La cajita de un proveedor del catálogo o la propia de una conexión, si existe. */
export function tileInfo(providerId: string, connections: ProviderConnection[]): ProviderInfo | null {
  if (isOwnTile(providerId)) return ownTiles(connections).find((p) => p.id === providerId) ?? null;
  return API_PROVIDERS.find((p) => p.id === providerId) ?? null;
}

/**
 * Las conexiones de una cajita. Personalizado ya no junta ninguna: es la cajita para conectar una
 * nueva; cada conexión personalizada vive en la suya.
 */
export function tileConnections(providerId: string, connections: ProviderConnection[]): ProviderConnection[] {
  if (isOwnTile(providerId)) return connections.filter((c) => `${OWN}${c.id}` === providerId);
  if (providerId === "custom") return [];
  return connectionsOf(providerId, connections);
}

// Los textos de la prueba viven en el core: el teléfono dice lo mismo.
export { probeText } from "@daimon/core";
