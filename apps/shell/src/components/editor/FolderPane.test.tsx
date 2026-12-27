// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const runHostCommand = vi.fn(async (_cmd: string) => ({ exitCode: 0, stdout: '', stderr: '' }));
vi.mock('../../app/hostCommands', async (orig) => ({
  ...(await orig<typeof import('../../app/hostCommands')>()),
  runHostCommand: (cmd: string) => runHostCommand(cmd),
}));

import type { WorkspaceFilesApi } from '../../hooks/useWorkspaceFiles';
import { FolderPane } from './FolderPane';

afterEach(() => {
  cleanup();
  runHostCommand.mockClear();
});

const filesApi = {
  files: [],
  refresh: async () => {},
  readFile: async () => '',
  writeFile: async () => {},
} as unknown as WorkspaceFilesApi;

describe('FolderPane', () => {
  it('la vista Carpeta muestra la carpeta de trabajo y debajo el árbol de archivos', () => {
    const withReadme = {
      ...filesApi,
      files: [{ name: 'README.md', path: 'README.md', isDir: false }],
    } as unknown as WorkspaceFilesApi;
    render(
      <FolderPane
        filesApi={withReadme}
        openFilePath={null}
        onOpenFile={() => {}}
        workspace=""
        workspaces={[{ id: '', label: 'daimon', hint: 'repo completo' }]}
        onSelectWorkspace={() => {}}
        onOpenLocalFolder={() => {}}
        onCloneRepo={() => {}}
      />,
    );
    const folder = screen.getByText('Carpeta de trabajo');
    const files = screen.getByText('Archivos');
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sincronizar directorio' })).toBeTruthy();
    expect(folder.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('FolderPane: carpeta en una línea', () => {
  const choices = [
    { id: '', label: 'daimon', hint: 'repo completo' },
    { id: 'apps', label: 'daimon/apps', hint: 'carpeta' },
  ];
  const renderFolder = (onSelect = () => {}) =>
    render(
      <FolderPane
        filesApi={filesApi}
        openFilePath={null}
        onOpenFile={() => {}}
        workspace=""
        workspaces={choices}
        onSelectWorkspace={onSelect}
        onOpenLocalFolder={() => {}}
        onCloneRepo={() => {}}
      />,
    );

  it('cerrada muestra sólo la carpeta elegida: el árbol queda a la vista', () => {
    renderFolder();
    expect(screen.getByRole('button', { name: /daimon/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('daimon/apps')).toBeNull();
    expect(screen.queryByText('Clonar repo...')).toBeNull();
  });

  it('al tocarla despliega las carpetas y elegir una la cierra', () => {
    const onSelect = vi.fn();
    renderFolder(onSelect);
    fireEvent.click(screen.getByRole('button', { name: /daimon/ }));
    expect(screen.getByText('Clonar repo...')).toBeTruthy();
    fireEvent.click(screen.getByText('daimon/apps'));
    expect(onSelect).toHaveBeenCalledWith('apps');
    expect(screen.queryByText('Clonar repo...')).toBeNull();
  });
});

describe('FolderPane: el desplegable de carpetas', () => {
  const choices = Array.from({ length: 18 }, (_, i) => ({ id: `c${i}`, label: `carpeta ${i}`, hint: '' }));
  const openList = () => {
    render(
      <FolderPane
        workspace="c0"
        workspaces={choices}
        onSelectWorkspace={() => {}}
        onOpenLocalFolder={() => {}}
        onCloneRepo={() => {}}
        filesApi={filesApi}
        openFilePath={null}
        onOpenFile={() => {}}
      />,
    );
    const trigger = screen.getByRole('button', { name: /carpeta 0/ });
    fireEvent.click(trigger);
    return trigger;
  };

  it('con muchas carpetas la lista tiene su propio desplazamiento: las acciones de abajo siguen a la vista', () => {
    openList();
    expect(screen.getByRole('button', { name: /carpeta 17/ }).closest('.overflow-y-auto.max-h-56')).not.toBeNull();
  });

  it('Escape la cierra y deja el foco en el selector', () => {
    const trigger = openList();
    fireEvent.keyDown(screen.getByRole('button', { name: /carpeta 17/ }), { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /carpeta 17/ })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
