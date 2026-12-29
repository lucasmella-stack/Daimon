// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GitRepoApi } from '../../hooks/useGitRepo';
import { ArgosLine } from './OpenInWindow';
import { ScmView } from './ScmView';

afterEach(cleanup);

function git(over: Partial<GitRepoApi> = {}): GitRepoApi {
  return {
    branch: 'main',
    branches: ['main', 'feat/una-rama-con-nombre-bastante-largo'],
    changes: [],
    sync: null,
    log: [],
    busy: false,
    refresh: vi.fn(async () => {}),
    checkout: vi.fn(async () => {}),
    createBranch: vi.fn(async () => {}),
    commitAll: vi.fn(async () => true),
    syncNow: vi.fn(async () => {}),
    pull: vi.fn(async () => {}),
    push: vi.fn(async () => {}),
    openPullRequest: vi.fn(async () => {}),
    cloneRepo: vi.fn(async () => {}),
    generateMessage: vi.fn(async () => null),
    commitFiles: vi.fn(async () => []),
    ...over,
  };
}

// 29/12: el nombre estaba escrito a mano y en el repo de cualquiera el panel decía «daimon».
it('ScmView dice el nombre del repo en el que corre git', () => {
  render(<ScmView repo="tienda" git={git()} onOpenFile={() => {}} />);
  expect(screen.getByText('tienda')).toBeTruthy();
  expect(screen.queryByText('daimon')).toBeNull();
});

// Lucas, 3/12: el desplegable de ramas ocupaba la ventana y «Crear rama nueva» era una rama más.
describe('ScmView: el desplegable de ramas', () => {
  it('«Crear rama nueva» va primero, en color y separada; la lista desliza con alto tope', () => {
    const api = git();
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByTitle('Cambiar de rama (git checkout)'));

    const menu = screen.getByRole('menu', { name: 'Cambiar de rama' });
    const filas = within(menu).getAllByRole('menuitem');
    expect(filas[0]!.textContent).toContain('Crear rama nueva');
    expect(filas[0]!.className).toContain('text-(--color-repo-title)');
    expect(filas[1]!.className).not.toContain('text-(--color-repo-title)');
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
    expect(menu.parentElement?.className).toContain('max-h-64');
    expect(menu.parentElement?.className).toContain('overflow-y-auto');

    fireEvent.click(within(menu).getByText('feat/una-rama-con-nombre-bastante-largo'));
    expect(api.checkout).toHaveBeenCalledWith('feat/una-rama-con-nombre-bastante-largo');
  });

  // El /optimus del 3/12: partido en dos menús, con el teclado no se llegaba a ninguna rama.
  it('con las flechas se baja de «Crear rama nueva» a las ramas', () => {
    const api = git();
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByTitle('Cambiar de rama (git checkout)'));
    const menu = screen.getByRole('menu', { name: 'Cambiar de rama' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(api.createBranch).not.toHaveBeenCalled();
    expect(api.checkout).toHaveBeenCalledWith('main');
  });

  it('sin ramas queda sólo «Crear rama nueva», sin una línea suelta', () => {
    render(<ScmView repo="tienda" git={git({ branch: '', branches: [] })} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByTitle('Cambiar de rama (git checkout)'));
    const menu = screen.getByRole('menu', { name: 'Cambiar de rama' });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    expect(within(menu).queryByRole('separator')).toBeNull();
  });
});

describe('ScmView: más acciones', () => {
  it('«Crear PR» a secas, sin la descripción del navegador', () => {
    const api = git();
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Crear PR' }));
    expect(api.openPullRequest).toHaveBeenCalled();
    expect(screen.queryByText(/navegador/)).toBeNull();
  });
});

// Guardas para partir ScmView en piezas (3/12): lo que hace hoy, sin cambiarlo.
describe('ScmView: commit, cambios y sincronizar', () => {
  const dirty = [
    { path: 'src/a.ts', code: ' M', label: 'Modificado' },
    { path: 'src/b.ts', code: ' D', label: 'Borrado' },
  ];

  it('Ctrl+Enter hace commit con el mensaje y lo vacía si salió bien', async () => {
    const api = git({ changes: dirty });
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    const input = screen.getByPlaceholderText(/Ctrl\+Enter para commit en "main"/);
    fireEvent.change(input, { target: { value: 'fix: algo' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(api.commitAll).toHaveBeenCalledWith('fix: algo');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));
  });

  it('si el commit falla el mensaje queda', async () => {
    const api = git({ changes: dirty, commitAll: vi.fn(async () => false) });
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    const input = screen.getByPlaceholderText(/Ctrl\+Enter/);
    fireEvent.change(input, { target: { value: 'fix: algo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    await waitFor(() => expect(api.commitAll).toHaveBeenCalled());
    expect((input as HTMLInputElement).value).toBe('fix: algo');
  });

  it('sin cambios, Commit y generar quedan apagados y dice «Árbol limpio.»', () => {
    render(<ScmView repo="tienda" git={git()} onOpenFile={() => {}} />);
    expect(screen.getByText('Árbol limpio.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Commit' }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Generar mensaje de commit con el modelo' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('el modelo redacta el mensaje', async () => {
    const api = git({ changes: dirty, generateMessage: vi.fn(async () => 'feat: redactado') });
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Generar mensaje de commit con el modelo' }));
    await waitFor(() =>
      expect((screen.getByPlaceholderText(/Ctrl\+Enter/) as HTMLInputElement).value).toBe('feat: redactado'),
    );
  });

  it('un cambio abre su archivo; uno borrado no se puede abrir', () => {
    const onOpenFile = vi.fn();
    render(<ScmView repo="tienda" git={git({ changes: dirty })} onOpenFile={onOpenFile} />);
    fireEvent.click(screen.getByTitle('Modificado — src/a.ts'));
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts');
    expect((screen.getByTitle('Borrado — src/b.ts') as HTMLButtonElement).disabled).toBe(true);
  });

  it('en el modo Argos un cambio se abre en su ventana; uno borrado no tiene botón', () => {
    const onOpenFile = vi.fn();
    render(
      <ArgosLine.Provider value="#2fbf8f">
        <ScmView repo="tienda" git={git({ changes: dirty })} onOpenFile={onOpenFile} />
      </ArgosLine.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Abrir src/a.ts en una ventana' }));
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts');
    expect(screen.queryByRole('button', { name: 'Abrir src/b.ts en una ventana' })).toBeNull();
  });

  it('Sincronizar llama a syncNow y muestra lo que falta bajar y subir', () => {
    const api = git({ sync: { behind: 2, ahead: 3 } as GitRepoApi['sync'] });
    render(<ScmView repo="tienda" git={api} onOpenFile={() => {}} />);
    const button = screen.getByRole('button', { name: 'Sincronizar' });
    expect(button.textContent).toBe('23');
    fireEvent.click(button);
    expect(api.syncNow).toHaveBeenCalled();
  });
});
