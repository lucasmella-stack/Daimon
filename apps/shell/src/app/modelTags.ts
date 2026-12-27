/**
 * Las dos etiquetas de modelo: Arquitecto y Peón.
 *
 * Espejo de `services/host/daimon_host/model_tags.py`: mismos ids en el wire,
 * mismo orden, mismos rótulos. Son los dos puestos del Equipo: el Arquitecto
 * escribe la spec y revisa cada micro-tarea, el Peón las hace. Cualquiera de
 * los dos puede ser un modelo local o de la nube.
 */

// Viven en el core (el Cerebro del teléfono muestra los mismos puestos).
export { LOCAL_TARGET, MODEL_TAG_LABELS, MODEL_TAGS, type ModelTag } from '@daimon/core';
import type { ModelTag } from '@daimon/core';

/**
 * Con qué etiqueta corre una corrida de un solo modelo cuando nadie eligió
 * nada (el arranque rápido de Work sin el Equipo): el Peón, el modelo de
 * trabajo. Espejo de `DEFAULT_TEAM_TAG` del host.
 */
export const DEFAULT_TEAM_TAG: ModelTag = 'peon';
