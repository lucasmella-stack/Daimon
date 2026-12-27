// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { RunDiffState } from '../../hooks/useRunDiff';
import { DiffPane } from './DiffPane';

const { state, useRunDiffMock } = vi.hoisted(() => {
  const state: { current: RunDiffState | null } = { current: null };
  const useRunDiffMock = vi.fn(() => state.current);
  return { state, useRunDiffMock };
});

vi.mock('../../hooks/useRunDiff', () => ({
  useRunDiff: useRunDiffMock,
}));

afterEach(() => {
  cleanup();
  useRunDiffMock.mockClear();
});

function withState(partial: Partial<RunDiffState>): void {
  state.current = { files: [], status: '', checksum: '', loading: false, error: null, archived: false, ...partial };
}

/** El diff lo pide el panel (uno solo para Resumen y Cambios) y Cambios lo recibe. */
function DiffPaneWith(props: Omit<React.ComponentProps<typeof DiffPane>, 'diff'>) {
  return <DiffPane {...props} diff={state.current!} />;
}

describe('DiffPane', () => {
  it('dibuja un bloque por archivo con su balance de líneas', () => {
    withState({
      files: [
        {
          path: 'src/add.py',
          status: 'modified',
          additions: 1,
          deletions: 1,
          lines: [
            { kind: 'meta', text: '@@ -1 +1 @@' },
            { kind: 'del', text: '-a - b' },
            { kind: 'add', text: '+a + b' },
          ],
        },
      ],
      checksum: 'abc',
    });

    render(<DiffPaneWith runId="r1" live />);

    expect(screen.getByText('src/add.py')).toBeTruthy();
    expect(screen.getByText('+1')).toBeTruthy();
    expect(screen.getByText('−1')).toBeTruthy();
    expect(screen.getByText('+a + b')).toBeTruthy();
  });

  it('sin ejecución explica qué hacer, no se queda en blanco', () => {
    withState({});
    render(<DiffPaneWith runId={null} live={false} />);

    expect(screen.getByText(/todavía no hay una ejecución/i)).toBeTruthy();
  });

  it('con ejecución y sin cambios lo dice', () => {
    withState({ checksum: 'vacio' });
    render(<DiffPaneWith runId="r1" live />);

    expect(screen.getByText(/sin cambios/i)).toBeTruthy();
  });

  it('el error del host se ve', () => {
    withState({ error: 'run is not backed by a coding worktree' });
    render(<DiffPaneWith runId="r1" live />);

    expect(screen.getByRole('alert').textContent).toContain('coding worktree');
  });

  it('con la corrida cerrada y sin diff guardado dice que ya no está, sin el error crudo', () => {
    withState({ error: 'El workspace no existe' });
    render(<DiffPaneWith runId="r1" live={false} />);

    expect(screen.getByText('El diff ya no está: la corrida se cerró y no guardó cambios.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('no pide el diff por su cuenta: muestra el que le pasa el panel', () => {
    withState({ checksum: 'vacio' });
    render(<DiffPaneWith runId="r7" live onReviewed={vi.fn()} />);
    expect(useRunDiffMock).not.toHaveBeenCalled();
    expect(screen.getByText(/sin cambios/i)).toBeTruthy();
  });
});

describe('DiffPane: revisar es una decisión, atada a lo que se vio', () => {
  const files = [{ path: 'a.py', status: 'modified' as const, additions: 1, deletions: 0, lines: [{ kind: 'add' as const, text: '+x' }] }];

  it('mostrar el diff no lo marca; "Marcar como revisado" sí, con el checksum que se ve', () => {
    withState({ files, checksum: 'abc' });
    const onReviewed = vi.fn();
    render(<DiffPaneWith runId="r1" live={false} onReviewed={onReviewed} reviewedChecksum={null} />);
    expect(onReviewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como revisado' }));
    expect(onReviewed).toHaveBeenCalledWith('abc');
  });

  it('lo revisado lo dice el kernel: al reabrir Cambios sigue "Revisado"', () => {
    withState({ files, checksum: 'abc' });
    render(<DiffPaneWith runId="r1" live={false} onReviewed={vi.fn()} reviewedChecksum="abc" />);
    expect(screen.queryByRole('button', { name: 'Marcar como revisado' })).toBeNull();
    expect(screen.getByText('Revisado')).toBeTruthy();
  });

  it('si el diff cambia después de revisarlo, hay que revisarlo de nuevo', () => {
    withState({ files, checksum: 'def' });
    render(<DiffPaneWith runId="r1" live onReviewed={vi.fn()} reviewedChecksum="abc" />);
    expect(screen.getByRole('button', { name: 'Marcar como revisado' })).toBeTruthy();
  });

  it('el diff guardado de una corrida cerrada no se puede marcar: ya no es lo que se integraría', () => {
    withState({ files, checksum: '', archived: true });
    render(<DiffPaneWith runId="r1" live={false} onReviewed={vi.fn()} reviewedChecksum={null} />);
    expect(screen.queryByRole('button', { name: 'Marcar como revisado' })).toBeNull();
  });

  it('con el diff sin poder leerse, no se ofrece marcar lo que quedó en pantalla', () => {
    withState({ files, checksum: 'abc', error: 'No se pudo leer el diff del worktree.' });
    render(<DiffPaneWith runId="r1" live onReviewed={vi.fn()} reviewedChecksum={null} />);
    expect(screen.queryByRole('button', { name: 'Marcar como revisado' })).toBeNull();
  });
});
