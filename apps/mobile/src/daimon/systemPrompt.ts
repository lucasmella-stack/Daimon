import { identityFrame, normalizeProfile, profilePrompt } from "@daimon/core";

import { settingsClient } from "../bots/client";

/**
 * El estilo del chat en el teléfono. Desde el 22/12 un bloque HTML se abre en el canvas del teléfono
 * (`src/canvas`), como en el escritorio: se le pide uno cuando la persona quiere una app o una web.
 */
const PHONE_CHAT_STYLE =
  "Estás en el chat del teléfono. Respondé en español rioplatense (usá vos: respondé, decí, querés), " +
  "de forma concisa y natural. Si te piden código, mostralo en un bloque de código breve. " +
  "Si te piden crear, mostrar o rehacer una app, web, juego o prototipo, respondé con un único bloque ```html``` completo y " +
  "autocontenido, con CSS y JS adentro, que funcione y entre en la pantalla de un teléfono: la app lo muestra en el canvas, " +
  "así que nunca digas que hay que copiarlo.";

/** Lo de cada turno que sale de los Ajustes compartidos: quién es Daimon y lo que sabe de la persona. */
export interface PhoneTurnContext {
  system: string;
  /** Lo que tiene candado en la ficha; el host lo agrega sólo si el turno se queda en la máquina. */
  privateContext: string | null;
}

/**
 * El modelo local leía «Escribí un cuento» como algo ya hecho y contestaba «contame qué escribiste»: 9 de 9
 * el 22/12. Con esta regla, 0 de 24. La del escritorio (`identity.ts`) no alcanzaba con este estilo: 5 de 24.
 */
const VOSEO_ORDERS =
  "Órdenes en voseo: «Escribí un cuento» significa «escribe un cuento»: escribilo vos ahora. Lo mismo «elegí», «decidí», " +
  "«describí», «resumí»: son pedidos para vos, hacelos ya. En cambio «Ayer escribí un cuento» dice cuándo: ahí la persona te " +
  "cuenta algo suyo, y le preguntás por eso.";

/**
 * El system de cada turno, como el del escritorio (`buildSystemPrompt`): el nombre y la personalidad
 * que se eligieron en Ajustes, lo abierto de la ficha y el estilo del teléfono. Lo que tiene candado
 * no va en el system: viaja aparte. Hasta el 29/11 el teléfono mandaba siempre la identidad de
 * fábrica, y cambiar el nombre en Ajustes no cambiaba nada.
 */
export function phoneTurnContext(settings: Record<string, unknown>): PhoneTurnContext {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const frame = identityFrame({ name: text(settings.daimonName), personality: text(settings.daimonPersonality) });
  const profile = normalizeProfile(settings.profile);
  const about = profilePrompt(profile, false);
  const system = `${about ? `${frame}\n${about}\n` : `${frame} `}${PHONE_CHAT_STYLE}\n${VOSEO_ORDERS}`;
  return { system, privateContext: profilePrompt(profile, true) || null };
}

/** El de fábrica: si el host no contesta los Ajustes, el turno sale igual. */
export const DEFAULT_TURN_CONTEXT = phoneTurnContext({});

/**
 * Los Ajustes se leen en cada turno: un cambio hecho en la PC o en el teléfono vale desde el
 * mensaje siguiente, sin reabrir nada. Si no se pueden leer, va lo último que se leyó (o el de
 * fábrica) y queda anotado.
 */
let last: PhoneTurnContext = DEFAULT_TURN_CONTEXT;

export async function readTurnContext(fetchSettings = () => settingsClient.fetch()): Promise<PhoneTurnContext> {
  try {
    last = phoneTurnContext((await fetchSettings()).settings);
  } catch (cause) {
    console.warn("Daimon: no se pudieron leer los Ajustes; el turno va con los últimos que se leyeron", cause);
  }
  return last;
}
