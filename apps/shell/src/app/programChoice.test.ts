// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listCliAgents, type CliAgentStatus } from './cliAgentsApi';
import {
  activeProgram,
  installedPrograms,
  PROGRAM_STORAGE_KEY,
  programWriter,
  readActiveProgram,
  readProgramSelected,
  saveProgramSelected,
  useInstalledPrograms,
  useProgramSelection,
} from './programChoice';

vi.mock('./cliAgentsApi', () => ({ listCliAgents: vi.fn() }));

afterEach(() => localStorage.clear());

describe('el programa elegido en el selector', () => {
  it('se guarda y se lee; lo que no es un programa conocido cuenta como ninguno', () => {
    expect(readProgramSelected()).toBeNull();
    saveProgramSelected('claude-code');
    expect(readProgramSelected()).toBe('claude-code');
    localStorage.setItem(PROGRAM_STORAGE_KEY, JSON.stringify('otro-programa'));
    expect(readProgramSelected()).toBeNull();
    saveProgramSelected(null);
    expect(readProgramSelected()).toBeNull();
  });

  it('sólo se ofrecen los instalados en esta máquina', () => {
    const cli = (id: string, installed: boolean) => ({ id, binary: id, installed });
    expect(installedPrograms([cli('claude-code', true), cli('codex', true)]).map((p) => p.id)).toEqual(['claude-code']);
    expect(installedPrograms([cli('claude-code', false)])).toEqual([]);
    expect(installedPrograms([])).toEqual([]);
  });

  // «así se puede usar como modelos y no hay que ir a la terminal».
  it('cada modelo que el host dice que el programa acepta es una entrada más, con el nombre a la vista', () => {
    const models = [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: '--otra-bandera', label: 'Mala' }];
    const offered = installedPrograms([{ id: 'claude-code', binary: 'claude', installed: true, models }]);

    // «Claude Code» a secas no va entre los modelos: parecía uno más y no decía cuál.
    expect(offered.map((p) => [p.id, p.label])).toEqual([
      ['claude-code:opus', 'Claude Opus'],
      ['claude-code:sonnet', 'Claude Sonnet'],
    ]);
    // Sólo si el host no sabe qué modelos tiene (uno viejo) queda el programa, con el que traiga.
    expect(installedPrograms([{ id: 'claude-code', binary: 'claude', installed: true }]).map((p) => p.label)).toEqual(['Claude Code']);
    expect(offered.every((p) => p.brand === 'anthropic')).toBe(true);
    // Los niveles de esfuerzo del programa valen para cualquiera de sus modelos.
    const withEfforts = installedPrograms([{ id: 'claude-code', binary: 'claude', installed: true, models, efforts: ['low', 'max', '--x'] }]);
    expect(withEfforts.map((p) => p.efforts)).toEqual([['low', 'max'], ['low', 'max']]);
    expect(offered[0]?.efforts).toEqual([]);
  });

  it('instalado pero sin la sesión iniciada se marca; si el host no lo sabe, no se afirma nada', () => {
    const cli = (signedIn?: boolean | null) => ({ id: 'claude-code', binary: 'claude', installed: true, signedIn });
    expect(installedPrograms([cli(false)])[0]?.signedOut).toBe(true);
    expect(installedPrograms([cli(true)])[0]?.signedOut).toBeUndefined();
    expect(installedPrograms([cli(null)])[0]?.signedOut).toBeUndefined();
    expect(installedPrograms([cli()])[0]?.signedOut).toBeUndefined();
  });

  it('una elección con modelo dice quién escribe y con cuál; una rara no es ninguna', () => {
    expect(programWriter('claude-code')).toEqual({ writerAgent: 'claude-code' });
    expect(programWriter('claude-code:opus')).toEqual({ writerAgent: 'claude-code', writerModel: 'opus' });
    expect(programWriter('claude-code:claude-opus-5-5')).toEqual({ writerAgent: 'claude-code', writerModel: 'claude-opus-5-5' });
    expect(programWriter('claude-code:--resume x')).toBeNull();
    expect(programWriter('claude-code:')).toBeNull();
    expect(programWriter('codex:opus')).toBeNull();
    expect(programWriter(null)).toBeNull();

    saveProgramSelected('claude-code:sonnet');
    expect(readProgramSelected()).toBe('claude-code:sonnet');
  });

  // «integremos como integramos la suscripción de claude».
  it('Gemini con la suscripción de Google es otro programa más, con sus modelos y su logo', () => {
    const models = [{ id: 'gemini-4-neon', label: 'Neon' }, { id: 'gemini-4-carbon', label: 'Carbon' }];
    const offered = installedPrograms([
      { id: 'claude-code', binary: 'claude', installed: true, models: [{ id: 'opus', label: 'Opus' }] },
      { id: 'antigravity', binary: 'agy', installed: true, models, efforts: ['low', 'high'] },
    ]);
    expect(offered.map((p) => [p.id, p.label, p.brand])).toEqual([
      ['claude-code:opus', 'Claude Opus', 'anthropic'],
      ['antigravity:gemini-4-neon', 'Gemini Neon', 'google'],
      ['antigravity:gemini-4-carbon', 'Gemini Carbon', 'google'],
    ]);
    expect(offered[1]?.efforts).toEqual(['low', 'high']);
    expect(programWriter('antigravity:gemini-4-neon')).toEqual({ writerAgent: 'antigravity', writerModel: 'gemini-4-neon' });
  });
});

// 17/12: el Chat suelta el programa al elegir un modelo; el Editor abierto tiene que enterarse.
it('el Editor abierto se entera si otro lado suelta el programa', () => {
  saveProgramSelected('claude-code:opus');
  const { result } = renderHook(() => useProgramSelection());
  expect(result.current[0]).toBe('claude-code:opus');
  act(() => saveProgramSelected(null));
  expect(result.current[0]).toBeNull();
});

it('si no se puede guardar, lo elegido no vuelve atrás', () => {
  const { result } = renderHook(() => useProgramSelection());
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new Error('lleno'); };
  try {
    act(() => result.current[1]('claude-code:opus'));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  expect(result.current[0]).toBe('claude-code:opus');
});

describe('el programa con el que se manda el pedido', () => {
  const claude = { id: 'claude-code', binary: 'claude', installed: true, models: [{ id: 'opus', label: 'Opus' }] };
  /** Abre el selector con lo que conteste el motor; devuelve el programa que muestra. */
  const open = async (answer: () => Promise<{ clis: CliAgentStatus[] }>) => {
    vi.mocked(listCliAgents).mockImplementation(answer);
    const { result, unmount } = renderHook(() => useInstalledPrograms());
    const shown = () => activeProgram(readProgramSelected(), result.current[0]);
    const atOnce = shown();
    await act(async () => {});
    const later = shown();
    unmount();
    return { atOnce, later };
  };
  const off = () => Promise.reject(new Error('sin motor'));

  // 20/12: el desplegable mostraba un modelo y el pedido salía con un programa guardado que no estaba instalado.
  it('es el elegido sólo si está instalado: si no, contesta el modelo que se ve', async () => {
    saveProgramSelected('claude-code:opus');
    await open(async () => ({ clis: [{ ...claude, installed: false }] }));
    expect(readActiveProgram()).toBeNull();
    await open(async () => ({ clis: [claude] }));
    expect(readActiveProgram()).toBe('claude-code:opus');
  });

  it('si el motor nunca dijo qué hay instalado, no manda ninguno', async () => {
    saveProgramSelected('claude-code:opus');
    expect(await open(off)).toEqual({ atOnce: null, later: null });
    expect(readActiveProgram()).toBeNull();
  });

  // 28/12: la ventana abre antes que el motor, y «no pude preguntar» contaba como «no está instalado».
  it('si el motor no contesta, sigue el elegido: el que se ve y el que sale', async () => {
    saveProgramSelected('claude-code:opus');
    await open(async () => ({ clis: [claude] }));
    expect(await open(off)).toEqual({ atOnce: 'claude-code:opus', later: 'claude-code:opus' });
    expect(readActiveProgram()).toBe('claude-code:opus');
  });

  it('cuando el motor dice que ya no está instalado, lo suelta', async () => {
    saveProgramSelected('claude-code:opus');
    await open(async () => ({ clis: [claude] }));
    expect(await open(async () => ({ clis: [{ ...claude, installed: false }] }))).toEqual({ atOnce: 'claude-code:opus', later: null });
    expect(readActiveProgram()).toBeNull();
  });
});
