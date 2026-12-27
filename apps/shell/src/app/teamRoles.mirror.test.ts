/**
 * `teamRoles.ts` repite los ids de agente del Equipo y la forma de sacar el
 * JSON de una respuesta, que son de `services/host/daimon_host/agent_kernel/equipo.py`.
 * Un id renombrado en el host dejaría la transcripción sin sellos; un patrón
 * distinto haría que la UI muestre otra spec que la que juzgó el host. Las dos
 * suites seguirían en verde.
 *
 * Igual que `modelTags.mirror.test.ts`, lee el archivo del host con `?raw` en
 * vez de comparar contra una copia. Si el módulo se mueve, el import falla; si
 * cambia de forma, el extractor tira el motivo. Nunca pasa sin comparar nada.
 */
import { describe, expect, it } from 'vitest';

import hostSource from '../../../../services/host/daimon_host/agent_kernel/equipo.py?raw';
import { ARQUITECTO_AGENT, JSON_FENCE, PEON_AGENT, REVIEW_AGENT } from './teamRoles';

/** El literal de una constante de nivel superior, o un error que dice cuál falta. */
function constant(name: string): string {
  const found = new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm').exec(hostSource);
  if (!found?.[1]) throw new Error(`${name} no tiene la forma esperada en equipo.py`);
  return found[1];
}

describe('teamRoles · espejo del host', () => {
  it('los ids de agente del Equipo son los del host', () => {
    expect(constant('ARQUITECTO')).toBe(ARQUITECTO_AGENT);
    expect(constant('REVIEW')).toBe(REVIEW_AGENT);
    expect(constant('PEON')).toBe(PEON_AGENT);
  });

  it('el bloque ```json se reconoce con el mismo patrón que el host', () => {
    const found = /^_FENCE\s*=\s*re\.compile\(r"(.*)", re\.DOTALL\)$/m.exec(hostSource);
    if (!found?.[1]) throw new Error('_FENCE no tiene la forma esperada en equipo.py');
    expect(found[1]).toBe(JSON_FENCE.source);
    // DOTALL en Python es el flag `s` acá: sin él, un JSON en varias líneas no calza.
    expect(JSON_FENCE.flags).toContain('s');
  });
});
