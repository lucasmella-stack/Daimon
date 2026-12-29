// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';

const runHostCommand = vi.fn(async (_cmd: string, _cwd?: string) => ({ exitCode: 0, stdout: '', stderr: '' }));
vi.mock('../../app/hostCommands', async (orig) => ({
  ...(await orig<typeof import('../../app/hostCommands')>()),
  runHostCommand: (cmd: string, cwd?: string) => runHostCommand(cmd, cwd),
}));

import { GitPane } from './GitPane';

afterEach(() => {
  cleanup();
  runHostCommand.mockClear();
});


let bump: () => void = () => {};

/** Un padre que se re-dibuja como el editor con cada sondeo, y pasa callbacks nuevos cada vez. */
function Parent() {
  const [, setN] = useState(0);
  bump = () => setN((n) => n + 1);
  return (
    <GitPane repo="tienda" appendOutput={(line) => void line} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} />
  );
}

describe('GitPane', () => {
  it('no vuelve a correr git cada vez que el editor se re-dibuja', async () => {
    render(<Parent />);
    await act(async () => {});
    const statusCalls = () => runHostCommand.mock.calls.filter(([c]) => String(c).startsWith('git status')).length;
    expect(statusCalls()).toBe(1);

    // El editor se re-dibuja con cada sondeo (~1 s): cinco sondeos seguidos.
    for (let i = 0; i < 5; i++) {
      await act(async () => bump());
    }
    expect(statusCalls()).toBe(1);
  });

  it('corre git en la carpeta de la sesión, no en la raíz de Daimon', async () => {
    const tienda = '/home/ana/Documentos/tienda';
    const { rerender } = render(
      <GitPane repo="tienda" appendOutput={() => {}} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd={tienda} />,
    );
    await act(async () => {});
    expect(runHostCommand.mock.calls.length).toBeGreaterThan(0);
    expect(runHostCommand.mock.calls.every(([, cwd]) => cwd === tienda)).toBe(true);

    // Otra sesión, otra carpeta: vuelve a leer el repo de ahí.
    runHostCommand.mockClear();
    rerender(<GitPane repo="tienda" appendOutput={() => {}} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd="repos/otro" />);
    await act(async () => {});
    const status = runHostCommand.mock.calls.filter(([c]) => String(c).startsWith('git status'));
    expect(status).toEqual([['git status --porcelain=v1', 'repos/otro']]);
  });
  it('una carpeta abierta desde el navegador no corre git en la raíz: avisa', async () => {
    render(<GitPane repo="tienda" appendOutput={() => {}} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd={null} />);
    await act(async () => {});
    expect(runHostCommand).not.toHaveBeenCalled();
    expect(screen.getByText(/abierta desde el navegador/i)).toBeTruthy();
  });

  it('si git no puede leer la carpeta, lo dice en vez de mostrar un repo vacío', async () => {
    runHostCommand.mockImplementation(async (cmd: string) =>
      cmd.startsWith('git status')
        ? { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository\n' }
        : { exitCode: 0, stdout: '', stderr: '' },
    );
    const lines: string[] = [];
    const { rerender } = render(
      <GitPane repo="tienda" appendOutput={(l) => lines.push(l)} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd="notas" />,
    );
    await act(async () => {});
    expect(lines.filter((l) => l.includes('not a git repository'))).toHaveLength(1);
    // Otra carpeta que tampoco es repo, con el mismo error: también se dice.
    rerender(<GitPane repo="tienda" appendOutput={(l) => lines.push(l)} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd="otras" />);
    await act(async () => {});
    expect(lines.filter((l) => l.includes('not a git repository'))).toHaveLength(2);
    runHostCommand.mockImplementation(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
  });

  it('una respuesta vieja de la carpeta anterior no pisa el repo de la nueva', async () => {
    let releaseOld: () => void = () => {};
    const oldGate = new Promise<void>((r) => (releaseOld = r));
    runHostCommand.mockImplementation(async (cmd: string, cwd?: string) => {
      if (cwd === 'vieja') await oldGate;
      if (cmd.startsWith('git branch --show-current')) return { exitCode: 0, stdout: `${cwd}-rama\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const { rerender } = render(
      <GitPane repo="tienda" appendOutput={() => {}} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd="vieja" />,
    );
    await act(async () => {});
    rerender(<GitPane repo="tienda" appendOutput={() => {}} model="m" onTreeChanged={() => {}} onOpenFile={() => {}} cwd="nueva" />);
    await act(async () => {});
    expect(screen.getAllByText('nueva-rama').length).toBeGreaterThan(0);
    await act(async () => releaseOld());
    expect(screen.queryAllByText('vieja-rama')).toHaveLength(0);
    expect(screen.getAllByText('nueva-rama').length).toBeGreaterThan(0);
    runHostCommand.mockImplementation(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
  });
});
