/**
 * La lista de claves compartidas está en dos lados (el cliente en core y el host): tienen que ser la
 * misma, o lo que guarda el teléfono no llega al escritorio.
 */
import { describe, expect, it } from 'vitest';
import { SHARED_SETTING_KEYS } from '@daimon/core';
import hostSource from '../../../../services/host/daimon_host/user_settings.py?raw';

describe('las claves compartidas del cliente y del host', () => {
  it('son las mismas', () => {
    const block = hostSource.slice(hostSource.indexOf('SHARED_KEYS'), hostSource.indexOf('}', hostSource.indexOf('SHARED_KEYS')));
    const host = [...block.matchAll(/"(\w+)":/g)].map((m) => m[1]);
    expect([...host].sort()).toEqual([...SHARED_SETTING_KEYS].sort());
  });
});
