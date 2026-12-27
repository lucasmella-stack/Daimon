/**
 * `modelTags.ts` se declara espejo de `services/host/daimon_host/model_tags.py`,
 * pero nada lo ataba: una cuarta etiqueta en el host volvería en `GET /tags` y la
 * UI la tiraría en silencio, con las dos suites en verde.
 *
 * Esta es la atadura, y lee el archivo del host en vez de comparar contra una
 * copia: un fixture sería un tercer espejo, con la misma forma de podrirse que
 * el que estamos arreglando. Se importa con `?raw` (Vite) y no con `node:fs`
 * porque la app no tiene los tipos de Node y no vamos a sumar una dependencia
 * por un test. Si el módulo del host se mueve, el import falla; si cambia de
 * forma, los extractores tiran el motivo. Nunca pasa sin comparar nada.
 */
import { describe, expect, it } from 'vitest';

import hostSource from '../../../../services/host/daimon_host/model_tags.py?raw';
import { DEFAULT_TEAM_TAG, LOCAL_TARGET, MODEL_TAGS, MODEL_TAG_LABELS } from './modelTags';

/** El cuerpo de una asignación de nivel superior, o un error que dice cuál falta. */
function assignment(name: string, open: '(' | '{'): string {
  const close = open === '(' ? '\\)' : '\\}';
  const body = new RegExp(`^${name}[^=\\n]*=\\s*\\${open}([^${close}]*)${close}`, 'm').exec(hostSource);
  if (!body?.[1]) throw new Error(`${name} no tiene la forma esperada en model_tags.py`);
  return body[1];
}

/** Los literales `"..."` de un bloque, en orden. */
function strings(body: string): string[] {
  return [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1] as string);
}

function scalar(name: string): string {
  const found = new RegExp(`^${name}[^=\\n]*=\\s*"([^"]*)"`, 'm').exec(hostSource);
  if (!found?.[1]) throw new Error(`${name} no tiene la forma esperada en model_tags.py`);
  return found[1];
}

describe('modelTags · espejo del host', () => {
  it('los ids y su orden son los del host', () => {
    expect(strings(assignment('MODEL_TAGS', '('))).toEqual([...MODEL_TAGS]);
  });

  it('los rótulos son los del host, etiqueta por etiqueta', () => {
    const pairs = strings(assignment('MODEL_TAG_LABELS', '{'));
    expect(pairs.length).toBe(MODEL_TAGS.length * 2);

    const hostLabels: Record<string, string> = {};
    for (let index = 0; index < pairs.length; index += 2) {
      hostLabels[pairs[index] as string] = pairs[index + 1] as string;
    }
    expect(hostLabels).toEqual(MODEL_TAG_LABELS);
  });

  it('el destino reservado y la etiqueta por defecto del equipo son los del host', () => {
    expect(scalar('LOCAL_TARGET')).toBe(LOCAL_TARGET);
    expect(scalar('DEFAULT_TEAM_TAG')).toBe(DEFAULT_TEAM_TAG);
  });
});
