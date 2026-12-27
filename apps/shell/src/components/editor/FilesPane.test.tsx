// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceFilesApi } from '../../hooks/useWorkspaceFiles';
import { FilesPane } from './FilesPane';

vi.mock('./LazyCodeEditor', () => ({
  LazyCodeEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Código" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

afterEach(cleanup);

function filesApi(contents: Record<string, string>, writeFile = vi.fn(async () => {})): WorkspaceFilesApi {
  return {
    files: [],
    loaded: true,
    loadError: null,
    refresh: vi.fn(async () => {}),
    readFile: vi.fn(async (path: string) => contents[path] ?? ''),
    writeFile,
  } as WorkspaceFilesApi;
}

const editor = () => screen.getByRole('textbox', { name: 'Código' }) as HTMLTextAreaElement;

describe('FilesPane: lo que no se guardó no se pierde', () => {
  it('al pasar a otro archivo y volver, el borrador sigue ahí (como en VS Code)', async () => {
    const api = filesApi({ 'a.ts': 'const a = 1;', 'b.ts': 'const b = 2;' });
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="a.ts" />);
    await waitFor(() => expect(editor().value).toBe('const a = 1;'));
    fireEvent.change(editor(), { target: { value: 'const a = 42;' } });

    rerender(<FilesPane filesApi={api} theme="dark" path="b.ts" />);
    await waitFor(() => expect(editor().value).toBe('const b = 2;'));
    expect(screen.getByText('1 archivo más sin guardar')).toBeTruthy();

    rerender(<FilesPane filesApi={api} theme="dark" path="a.ts" />);
    await waitFor(() => expect(editor().value).toBe('const a = 42;'));
    expect(screen.getByTitle('Cambios sin guardar')).toBeTruthy();
  });

  it('guardar suelta el borrador: volver al archivo lee lo guardado', async () => {
    const write = vi.fn(async () => {});
    const api = filesApi({ 'c.ts': 'v1', 'd.ts': 'otro' }, write);
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="c.ts" />);
    await waitFor(() => expect(editor().value).toBe('v1'));
    fireEvent.change(editor(), { target: { value: 'v2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /guardar/i }));
    });
    expect(write).toHaveBeenCalledWith('c.ts', 'v2');
    expect(screen.queryByTitle('Cambios sin guardar')).toBeNull();

    rerender(<FilesPane filesApi={api} theme="dark" path="d.ts" />);
    await waitFor(() => expect(editor().value).toBe('otro'));
    expect(screen.queryByText(/sin guardar/)).toBeNull();
  });

  it('un error al guardar se dice como error de guardado, y se va al guardar bien', async () => {
    const write = vi.fn().mockRejectedValueOnce(new Error('disco lleno')).mockResolvedValueOnce(undefined);
    const api = filesApi({ 'e.ts': 'x' }, write);
    render(<FilesPane filesApi={api} theme="dark" path="e.ts" />);
    await waitFor(() => expect(editor().value).toBe('x'));
    fireEvent.change(editor(), { target: { value: 'y' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /guardar/i }));
    });
    expect(screen.getByRole('alert').textContent).toBe('No se pudo guardar: disco lleno');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /guardar/i }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('volver a un borrador mientras otro archivo cargaba no deja el "Cargando archivo..." encima', async () => {
    let answer: (value: string) => void = () => {};
    const api = filesApi({ 'f.ts': 'f' });
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="f.ts" />);
    await waitFor(() => expect(editor().value).toBe('f'));
    fireEvent.change(editor(), { target: { value: 'f editado' } });
    vi.mocked(api.readFile).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    rerender(<FilesPane filesApi={api} theme="dark" path="lento.ts" />);
    expect(screen.getByText('Cargando archivo...')).toBeTruthy();
    rerender(<FilesPane filesApi={api} theme="dark" path="f.ts" />);
    await waitFor(() => expect(editor().value).toBe('f editado'));
    expect(screen.queryByText('Cargando archivo...')).toBeNull();
    answer('tarde');
  });

  it('escribir mientras el archivo todavía carga no inventa un borrador con lo del archivo anterior', async () => {
    let answer: (value: string) => void = () => {};
    const api = filesApi({ 'g.ts': 'g', 'h.ts': 'h' });
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="g.ts" />);
    await waitFor(() => expect(editor().value).toBe('g'));
    vi.mocked(api.readFile).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    rerender(<FilesPane filesApi={api} theme="dark" path="cargando.ts" />);
    fireEvent.change(editor(), { target: { value: 'g y algo' } });
    await act(async () => answer('contenido real'));
    rerender(<FilesPane filesApi={api} theme="dark" path="h.ts" />);
    await waitFor(() => expect(editor().value).toBe('h'));
    expect(screen.queryByText(/sin guardar/)).toBeNull();
  });

  it('lo que se escribe mientras se guarda queda como borrador', async () => {
    let finish: () => void = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const api = filesApi({ 'i.ts': 'uno', 'j.ts': 'otro' }, write);
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="i.ts" />);
    await waitFor(() => expect(editor().value).toBe('uno'));
    fireEvent.change(editor(), { target: { value: 'dos' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar/i }));
    fireEvent.change(editor(), { target: { value: 'tres' } });
    await act(async () => finish());
    expect(screen.getByTitle('Cambios sin guardar')).toBeTruthy();
    rerender(<FilesPane filesApi={api} theme="dark" path="j.ts" />);
    await waitFor(() => expect(editor().value).toBe('otro'));
    rerender(<FilesPane filesApi={api} theme="dark" path="i.ts" />);
    await waitFor(() => expect(editor().value).toBe('tres'));
  });
});

// «si entro a un archivo no puedo volver a la carpeta… y guardar sólo en formato ícono».
describe('FilesPane: la barra del archivo', () => {
  it('la flecha vuelve a la carpeta, y sin a dónde volver no se ofrece', async () => {
    const onBack = vi.fn();
    const api = filesApi({ 'src/a.ts': 'x' });
    const { rerender } = render(<FilesPane filesApi={api} theme="dark" path="src/a.ts" onBack={onBack} />);
    await waitFor(() => expect(editor().value).toBe('x'));
    fireEvent.click(screen.getByRole('button', { name: 'Volver a la carpeta' }));
    expect(onBack).toHaveBeenCalledTimes(1);

    rerender(<FilesPane filesApi={api} theme="dark" path="src/a.ts" />);
    expect(screen.queryByRole('button', { name: 'Volver a la carpeta' })).toBeNull();
  });

  it('guardar es sólo el ícono, con su nombre para quien no lo ve', async () => {
    const api = filesApi({ 'src/a.ts': 'x' });
    render(<FilesPane filesApi={api} theme="dark" path="src/a.ts" />);
    await waitFor(() => expect(editor().value).toBe('x'));
    const save = screen.getByRole('button', { name: 'Guardar' });
    expect(save.textContent).toBe('');
    expect(save.getAttribute('title')).toBe('Guardar');
  });

  it('de la ruta se lee primero el nombre del archivo', async () => {
    const api = filesApi({ '.github/FUNDING.yml': 'x' });
    render(<FilesPane filesApi={api} theme="dark" path=".github/FUNDING.yml" />);
    await waitFor(() => expect(editor().value).toBe('x'));
    expect(screen.getByText('FUNDING.yml').className).toMatch(/text-ink\b/);
    expect(screen.getByText('.github/').className).toMatch(/text-ink-faint/);
  });
});

// «los archivos png y eso no se abren» y «ponele botón para copiar al lado del de guardar».
describe('FilesPane: imágenes y copiar', () => {
  it('una imagen se muestra en vez de abrirse como texto, sin guardar ni copiar', async () => {
    const createObjectURL = vi.fn(() => 'blob:foto');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const api = { ...filesApi({}), readImage: vi.fn(async () => new Blob(['12345'], { type: 'image/png' })) };
    render(<FilesPane filesApi={api} theme="dark" path="img/logo.PNG" />);

    const img = (await screen.findByRole('img', { name: 'img/logo.PNG' })) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('blob:foto');
    expect(api.readImage).toHaveBeenCalledWith('img/logo.PNG');
    expect(api.readFile).not.toHaveBeenCalled();
    expect(screen.getByText('5 B')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Código' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copiar el contenido' })).toBeNull();
  });

  it('si la imagen no se puede traer, se dice por qué', async () => {
    const api = { ...filesApi({}), readImage: vi.fn(async () => Promise.reject(new Error('La imagen es demasiado grande.'))) };
    render(<FilesPane filesApi={api} theme="dark" path="foto.webp" />);
    expect((await screen.findByRole('alert')).textContent).toBe('La imagen es demasiado grande.');
  });

  it('copiar lleva al portapapeles lo que está en el editor, con lo no guardado', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<FilesPane filesApi={filesApi({ 'a.ts': 'const a = 1;' })} theme="dark" path="a.ts" />);
    await waitFor(() => expect(editor().value).toBe('const a = 1;'));
    fireEvent.change(editor(), { target: { value: 'const a = 2;' } });

    fireEvent.click(screen.getByRole('button', { name: 'Copiar el contenido' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const a = 2;'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copiar el contenido' }).getAttribute('title')).toBe('Copiado'));
  });
});
