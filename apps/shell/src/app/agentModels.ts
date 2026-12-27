/**
 * Del selector del editor a lo que entiende el kernel.
 *
 * El chat rutea por turno (local o nube); una ejecución de código usa el
 * mismo lado que el selector del editor.
 *
 * El equipo de código pide su modelo de una de dos formas, nunca las dos
 * (`CodingRunCreate.check_one_model_source` en el host las rechaza juntas):
 *  - `modelRef`: la persona eligió un modelo concreto en el selector del
 *    editor (B7, «editor-modelos-ajustes»). Manda
 *    sobre cualquier etiqueta.
 *  - `team`: la persona eligió el Equipo en el selector (el Arquitecto
 *    escribe la spec y revisa, el Peón hace las micro-tareas, cada uno con
 *    el modelo de su etiqueta). Vale también sin selector, como en el
 *    arranque rápido de Work Mode: la elección es una sola para toda la app.
 *  - `modelTag`: sin selector ni Equipo, la corrida cae a la etiqueta por
 *    defecto. El host la resuelve contra el registro de conexiones.
 * `teamChoiceFor` es el único lugar que decide cuál de las dos viaja.
 */

import type { ModelTag } from './modelTags';
import { readTeamSelected } from './teamChoice';
import type { ProviderConnection } from './providerConnectionsApi';
import { loadAgentTeamPrefs, type AgentTeamPrefs } from './agentTeamPrefs';
import { readVariant } from './effort';
import { programWriter } from './programChoice';

export type AgentWriter = 'native-coder' | 'codex' | 'claude-code' | 'antigravity' | 'opencode-qwen';

export type AgentModelChoice = AgentModelSource & {
  /** El modelo del programa que escribe (Claude Code: `opus`, `sonnet`…), si se eligió uno. */
  writerModel?: string;
  /** El esfuerzo del programa que escribe (`low`…`max`), si se eligió uno. */
  writerEffort?: string;
  /** El esfuerzo de razonamiento del modelo de nube elegido (`app/effort.ts`), si no es Default. */
  reasoningVariant?: string;
};

type AgentModelSource =
  | {
      writerAgent: AgentWriter;
      /** `local`, `cloud`, `connection:<id>` o `connection:<id>/<modelo>`. */
      modelRef: string;
    }
  | {
      writerAgent: AgentWriter;
      modelTag: ModelTag;
    }
  | {
      writerAgent: AgentWriter;
      /** El Equipo: Arquitecto y Peón, cada uno con su modelo. */
      team: true;
    };

/** Lo que ve el selector del editor: modo de ruteo y lo que hay elegido. */
export interface ModelSelectorState {
  mode: 'local' | 'cloud';
  canUseRemoteModels: boolean;
  /** Modelo cloud elegido en el selector, si hay alguno. */
  cloudModelId?: string;
  /** Conexiones de proveedor conocidas por el host. */
  connections?: ProviderConnection[];
  /** El Equipo elegido en el selector; si está, manda sobre el modelo. */
  team?: boolean;
  /**
   * Un programa con suscripción propia elegido en el selector (`programChoice.ts`): escribe él,
   * con su propio modelo. Manda sobre lo que digan las prefs del Equipo.
   */
  program?: string | null;
}

export function modelRefFor(
  input: ModelSelectorState,
  prefs: AgentTeamPrefs = loadAgentTeamPrefs(),
): { writerAgent: AgentWriter; modelRef: string } {
  const wantsCloud = input.mode !== 'local';
  // El escritor no es fijo: sale de la pestaña Modelos (prefs persistidas).
  const writerAgent: AgentWriter = prefs.writerAgent;

  // El GGUF cargado en llama-server es el único modelo local: elegir uno del
  // catálogo local no cambia quién responde, así que ni siquiera miramos
  // cloudModelId acá.
  if (!wantsCloud || !input.canUseRemoteModels) {
    return { writerAgent, modelRef: 'local' };
  }

  const { cloudModelId, connections } = input;
  if (!cloudModelId || !connections || connections.length === 0) {
    // Comportamiento de hoy: "la conexión activa, con su modelo por defecto".
    return { writerAgent, modelRef: 'cloud' };
  }

  const owner = connections.find((connection) => connection.default_model === cloudModelId);
  if (owner) {
    // La conexión que tiene este modelo como default es su dueña: preferirla
    // sobre forzar un override a la conexión activa.
    return { writerAgent, modelRef: `connection:${owner.id}` };
  }

  // Un gratis lo sirve la conexión que lo publica, sea o no la activa: se ofrece siempre.
  const free = connections.find(
    (connection) => connection.api_key_configured && connection.free_models?.includes(cloudModelId),
  );
  if (free) {
    return { writerAgent, modelRef: `connection:${free.id}/${cloudModelId}` };
  }

  const active = connections.find((connection) => connection.active);
  // Un tildado de otra API lo sirve esa API (16/12), salvo que la activa también lo tenga tildado.
  const chosen = active?.chosen_models?.includes(cloudModelId)
    ? undefined
    : connections.find(
        (connection) =>
          !connection.active && connection.api_key_configured && connection.chosen_models?.includes(cloudModelId),
      );
  if (chosen) {
    return { writerAgent, modelRef: `connection:${chosen.id}/${cloudModelId}` };
  }
  if (!active) {
    return { writerAgent, modelRef: 'cloud' };
  }

  // El host no valida el override contra un catálogo (resolve_agent_endpoint
  // usa `model_override or connection.default_model` tal cual): si el modelo
  // elegido no lo sirve este proveedor, el error llega desde el proveedor,
  // visible, no en silencio.
  return { writerAgent, modelRef: `connection:${active.id}/${cloudModelId}` };
}

/**
 * Qué elección manda el equipo de código: el Equipo, una referencia concreta
 * o una etiqueta, nunca dos a la vez.
 *
 * Con `selector`, manda lo que la persona eligió ahí: el Equipo, o un modelo
 * concreto (delega en `modelRefFor` sin tocar su resultado, B7). Sin
 * `selector` —como el arranque rápido de Work Mode— vale la elección guardada
 * del Equipo; si no está, cae a la etiqueta por defecto de las prefs en vez de
 * fabricar un `modelRef` a ciegas.
 *
 * @param selector Estado del selector del editor, si el llamador tiene uno.
 * @param prefs Prefs del equipo (pestaña Modelos); por defecto las guardadas.
 * @param teamSelected La elección guardada del Equipo, para los llamadores sin selector.
 */
export function teamChoiceFor(
  selector?: ModelSelectorState,
  prefs: AgentTeamPrefs = loadAgentTeamPrefs(),
  teamSelected?: boolean,
): AgentModelChoice {
  if (selector) {
    // El programa escribe con su suscripción; el modelo del selector viaja igual, porque el host
    // exige una sola fuente de modelo y la usa para lo que no hace el programa.
    const program = programWriter(selector.program);
    if (program) {
      // El esfuerzo del programa se guarda con su elección (`ModelSelect`), como el de un modelo.
      const effort = readVariant(selector.program ?? undefined);
      return { ...modelRefFor(selector, prefs), ...program, ...(effort ? { writerEffort: effort } : {}) };
    }
    if (selector.team) return { writerAgent: prefs.writerAgent, team: true };
    // El esfuerzo elegido al lado del modelo viaja con el pedido, como en el chat.
    const variant = selector.mode === 'cloud' ? readVariant(selector.cloudModelId) : null;
    return { ...modelRefFor(selector, prefs), ...(variant ? { reasoningVariant: variant } : {}) };
  }
  if (teamSelected ?? readTeamSelected()) {
    return { writerAgent: prefs.writerAgent, team: true };
  }
  // Sin selector no hay modelRef que preservar: cae a la etiqueta por defecto
  // de las prefs, no a una fija en código.
  return { writerAgent: prefs.writerAgent, modelTag: prefs.defaultTag };
}

/**
 * Traduce una `AgentModelChoice` a las claves snake_case del body de
 * `POST /coding-runs` que dicen de dónde sale el modelo. Único punto de esa
 * traducción: así una clave camelCase nunca llega al host, y el body nunca lleva
 * dos fuentes de modelo juntas porque `AgentModelChoice` no puede tenerlas a la
 * vez. Lo del programa que escribe y el esfuerzo (`writer_model`, `writer_effort`,
 * `reasoning_variant`) no son fuentes de modelo: los agrega quien arma el pedido.
 */
export function modelChoiceWireFields(
  choice: AgentModelChoice,
): { model_ref: string } | { model_tag: ModelTag } | { team: true } {
  if ('team' in choice) {
    return { team: true };
  }
  if ('modelRef' in choice) {
    return { model_ref: choice.modelRef };
  }
  return { model_tag: choice.modelTag };
}
