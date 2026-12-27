import { describe, expect, it } from 'vitest';

import { isRepoWorkspace } from './repoTree';

describe('isRepoWorkspace', () => {
  it('acepta el repo principal, sus subcarpetas y una ruta absoluta', () => {
    expect(isRepoWorkspace('')).toBe(true);
    expect(isRepoWorkspace('.')).toBe(true);
    expect(isRepoWorkspace('repos/mi-app')).toBe(true);
    expect(isRepoWorkspace('/home/ana/proyectos/mi-juego')).toBe(true);
  });

  it('rechaza los ids de carpeta local, que no son rutas', () => {
    expect(isRepoWorkspace('local:8f1c-42aa')).toBe(false);
    expect(isRepoWorkspace('local:')).toBe(false);
  });
});
