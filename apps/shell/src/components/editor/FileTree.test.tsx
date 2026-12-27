// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileTree } from './FileTree';
import { ArgosLine } from './OpenInWindow';

afterEach(cleanup);

describe('FileTree en el modo Argos', () => {
  it('cada archivo tiene su botón para abrirlo en una ventana; las carpetas no, y fuera del modo tampoco', () => {
    const files = [{ name: 'src', path: 'src', isDir: true, children: [] }, { name: 'a.py', path: 'lib/a.py', isDir: false }];
    const onSelectFile = vi.fn();
    const tree = (line: string | null) => (
      <ArgosLine.Provider value={line}>
        <FileTree files={files} loaded loadError={null} selectedPath={null} onSelectFile={onSelectFile} />
      </ArgosLine.Provider>
    );
    const { rerender } = render(tree('#2fbf8f'));
    const buttons = screen.getAllByRole('button', { name: /en una ventana$/ });
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Abrir a.py en una ventana']);
    fireEvent.click(buttons[0]!);
    expect(onSelectFile).toHaveBeenCalledWith('lib/a.py');
    rerender(tree(null));
    expect(screen.queryByRole('button', { name: /en una ventana$/ })).toBeNull();
  });
});

describe('FileTree con un archivo elegido', () => {
  it('se distingue del resto: con relleno propio, no con el color del panel', () => {
    const files = [{ name: 'a.py', path: 'a.py', isDir: false }, { name: 'b.py', path: 'b.py', isDir: false }];
    render(<FileTree files={files} loaded loadError={null} selectedPath="a.py" onSelectFile={vi.fn()} />);
    const chosen = screen.getByRole('button', { name: 'a.py' });
    expect(chosen.getAttribute('aria-current')).toBe('true');
    expect(chosen.className).toContain('bg-field');
    expect(chosen.className).not.toContain('bg-surface-raised');
    expect(screen.getByRole('button', { name: 'b.py' }).getAttribute('aria-current')).toBeNull();
  });
});

describe('FileTree sin archivos', () => {
  it('mientras carga lo dice; cargada y vacía, también — no "cargando" para siempre', () => {
    const { rerender } = render(<FileTree files={[]} loaded={false} loadError={null} selectedPath={null} onSelectFile={vi.fn()} />);
    expect(screen.getByText('Cargando workspace...')).toBeTruthy();
    rerender(<FileTree files={[]} loaded loadError={null} selectedPath={null} onSelectFile={vi.fn()} />);
    expect(screen.queryByText('Cargando workspace...')).toBeNull();
    expect(screen.getByText('La carpeta está vacía.')).toBeTruthy();
  });

  it('si no se pudieron leer los archivos, muestra por qué', () => {
    render(<FileTree files={[]} loaded loadError="Load failed" selectedPath={null} onSelectFile={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain('Load failed');
  });

  it('si falla una sincronización con el árbol ya cargado, avisa sin tapar los archivos', () => {
    const files = [{ name: 'README.md', path: 'README.md', isDir: false }];
    render(<FileTree files={files} loaded loadError="Load failed" selectedPath={null} onSelectFile={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain('Load failed');
    expect(screen.getByText('README.md')).toBeTruthy();
  });
});
