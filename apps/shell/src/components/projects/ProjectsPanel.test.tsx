// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { askProject, deleteProjectSource, fetchProjectSourceFile, getProjectRagStatus, listProjectAnswers, listProjectConversations, indexProject, listProjects, listProjectSources, uploadProjectSource, type AskResult } from '../../app/projectsApi';
import { ProjectsPanel } from './ProjectsPanel';
import { waitForIndexJob, withoutFragmentMarkers } from './projectsHelpers';
import { openProjectChat, resetProjectConversationsForTests } from '../../app/projectConversations';

vi.mock('../../app/projectsApi', async (importOriginal) => ({
  askProject: vi.fn(),
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  deleteProjectSource: vi.fn(),
  fetchProjectSourceFile: vi.fn(),
  listProjectAnswers: vi.fn(),
  listProjectConversations: vi.fn(),
  deleteProjectConversation: vi.fn(),
  getProjectRagStatus: vi.fn(),
  getRagHealth: vi.fn(),
  indexProject: vi.fn(),
  listProjects: vi.fn(),
  listProjectSources: vi.fn(),
  // La de verdad: traduce los errores del motor, y es parte de lo que se prueba.
  ragErrorText: (await importOriginal<typeof import('../../app/projectsApi')>()).ragErrorText,
  PROJECT_SOURCE_ACCEPT: '.pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown',
  uploadProjectSource: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(listProjectAnswers).mockResolvedValue({ answers: [] });
  vi.mocked(listProjectConversations).mockResolvedValue({ conversations: [] });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  resetProjectConversationsForTests();
});

describe('ProjectsPanel', () => {
  it('shows load errors even before a project exists', async () => {
    vi.mocked(listProjects).mockRejectedValue(new Error('Host de proyectos no disponible'));
    render(<ProjectsPanel />);
    expect((await screen.findByRole('alert')).textContent).toContain('Host de proyectos no disponible');
  });

  it('sin proyectos hay un solo formulario y nada que plegar', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [] });
    render(<ProjectsPanel />);
    expect(await screen.findByLabelText('Nombre del proyecto')).toBeTruthy();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('button', { name: /minimizar|expandir/i })).toBeNull();
  });

  it('para qué sirve Proyectos está en el «?», no escrito en la pantalla', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [] });
    render(<ProjectsPanel />);
    await screen.findByLabelText('Nombre del proyecto');
    expect(screen.queryByText(/Subí documentos y preguntá/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Proyectos»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Subí documentos y preguntá');
  });

  it('sin MonkeyGrab lo dice en castellano, no con el error de la conexión', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tienda', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: false, reason: 'MonkeyGrab service unreachable at http://127.0.0.1:5050: [Errno 111] Connection refused', commit: null, pin_match: null, cuda: {} } });
    render(<ProjectsPanel />);

    const notice = await screen.findByText(/No se puede buscar en los documentos/);
    expect(notice.textContent).toBe('No se puede buscar en los documentos. Falta MonkeyGrab, que se instala aparte, o no está andando.');
    // Con un proyecto abierto el encabezado es de él: el «?» de la sección no va al lado de su nombre.
    expect(screen.queryByRole('button', { name: /^Qué es/ })).toBeNull();
  });

  it('si la lista no se pudo leer, lo dice y no ofrece crear el primero', async () => {
    vi.mocked(listProjects).mockRejectedValue(new Error('El host no contesta'));
    render(<ProjectsPanel />);
    expect((await screen.findByRole('alert')).textContent).toContain('El host no contesta');
    expect(screen.queryByText(/Subí documentos y preguntá/)).toBeNull();
    expect(screen.queryByText('Elegí un proyecto.')).toBeNull();
  });

  it('un nombre larguísimo no saca de pantalla la fila ni la confirmación de borrar', async () => {
    const name = 'Llama'.repeat(40);
vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name, description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: false, reason: 'CUDA is not available', commit: null, pin_match: null, cuda: {} } });
    render(<ProjectsPanel />);

    // En la lista el nombre se recorta (entero en el title) y la confirmación usa una versión corta.
    const shown = await within(await screen.findByRole('complementary')).findByTitle(name);
    expect(shown.className).toContain('truncate');
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar proyecto' }));
    for (const asked of screen.getAllByText(/¿Eliminar/)) expect(asked.textContent!.length).toBeLessThan(80);
  });

  it('shows the engine health reason when the RAG is unavailable', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: false, reason: 'CUDA is not available', commit: null, pin_match: null, cuda: {} } });
    render(<ProjectsPanel />);
    expect((await screen.findByRole('alert')).textContent).toContain('CUDA is not available');
  });

  it('asks the project and renders the streamed answer with its sources', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockImplementation(async (_id, _q, onToken) => {
      onToken('Mide '); onToken('X.');
      return { answerId: 'a', model: 'm', noResults: false, error: null, sources: [{ sourceId: 's', document: 'paper.pdf', pages: [2], bestPage: 2 }] };
    });
    render(<ProjectsPanel />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿Qué mide el paper?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    expect(await screen.findByText('Mide X.')).toBeTruthy();
    expect(screen.getByText('paper.pdf')).toBeTruthy();
    expect(vi.mocked(askProject).mock.calls[0]?.slice(0, 2)).toEqual(['p1', '¿Qué mide el paper?']);
  });

  it('no deja preguntar a un índice que quedó sin fuentes', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    render(<ProjectsPanel />);
    await screen.findByText('Agregá documentos desde la colección para empezar.');
    fireEvent.change(screen.getByLabelText('Pregunta al proyecto'), { target: { value: '¿Sigue ahí?' } });
    expect((screen.getByRole('button', { name: 'Preguntar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('muestra el selector de modelo y pregunta con el modelo elegido', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockResolvedValue({ answerId: 'a', model: 'deepseek-flash', noResults: false, error: null, sources: [] });
    render(<ProjectsPanel model="deepseek-flash" modelSelect={<button type="button">DeepSeek Flash</button>} />);
    expect(await screen.findByRole('button', { name: 'DeepSeek Flash' })).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿De qué trata?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    await waitFor(() => expect(askProject).toHaveBeenCalled());
    expect(vi.mocked(askProject).mock.calls[0]?.[3]).toBe('deepseek-flash');
  });

  it('con la caja vacía muestra la cara de Daimon en lugar de Enviar, como el chat', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    render(<ProjectsPanel idleAction={<button type="button">Activar voz</button>} />);
    expect(await screen.findByRole('button', { name: 'Activar voz' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Preguntar' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Pregunta al proyecto'), { target: { value: '¿De qué trata?' } });
    expect(screen.getByRole('button', { name: 'Preguntar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activar voz' })).toBeNull();
  });

  it('una cita abre el documento al lado, en su página, y se puede llevar a otra pestaña', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockResolvedValue({ answerId: 'a', model: 'm', noResults: false, error: null,
      sources: [{ sourceId: 's1', document: 'paper.pdf', pages: [4, 7], bestPage: 7 }] });
    vi.mocked(fetchProjectSourceFile).mockResolvedValue(new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
    const created = vi.fn(() => 'blob:fake-1');
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });

    render(<ProjectsPanel />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿Qué dice?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    fireEvent.click(await screen.findByRole('button', { name: /paper\.pdf\s*p\. 7/ }));

    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe('blob:fake-1#page=7'));
    expect(vi.mocked(fetchProjectSourceFile)).toHaveBeenCalledWith('p1', 's1');
    expect(screen.getByRole('link', { name: 'Abrir en una pestaña nueva' }).getAttribute('href')).toBe('blob:fake-1#page=7');

    // Como en MonkeyGrab: el documento a la izquierda, la charla a la derecha y la columna de
    // proyectos se corre para dejarles el ancho.
    const viewer = screen.getByRole('complementary', { name: 'Documento paper.pdf' });
    expect(viewer.getAttribute('data-viewer-mode')).toBe('split');
    const chat = screen.getByLabelText('Pregunta al proyecto');
    expect(viewer.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chat.closest('[hidden]')).toBeNull();
    expect(screen.getByLabelText('Nuevo proyecto').closest('aside')?.hidden).toBe(true);

    // Cerrar suelta el blob (no se acumulan documentos en memoria) y la columna vuelve.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar documento' }));
    expect(revoked).toHaveBeenCalledWith('blob:fake-1');
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByLabelText('Nuevo proyecto').closest('aside')?.hidden).toBe(false);
    // El nombre del documento en la cita también lo abre al costado.
    fireEvent.click(screen.getAllByTitle('Ver el documento').find((el) => el.textContent?.includes('paper.pdf') && el.closest('aside') === null)!);
    expect((await screen.findByRole('complementary', { name: 'Documento paper.pdf' })).getAttribute('data-viewer-mode')).toBe('split');
  });

  it('el ojo de un documento lo abre en el lugar de la charla, y los botones de la columna van sin recuadro', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(fetchProjectSourceFile).mockResolvedValue(new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:eye'), revokeObjectURL: vi.fn() });
    render(<ProjectsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver paper.pdf' }));

    const viewer = await screen.findByRole('complementary', { name: 'Documento paper.pdf' });
    expect(viewer.getAttribute('data-viewer-mode')).toBe('full');
    // Una sola acción «ver» por documento para el teclado y el lector de pantalla: el ojo y el
    // nombre hacían lo mismo y el tabulador pasaba dos veces por cada fila.
    const aside = screen.getByLabelText('Nuevo proyecto').closest('aside')!;
    expect(within(aside).getAllByRole('button', { name: /paper\.pdf/ }).filter((b) => !/Quitar/.test(b.textContent ?? ''))).toHaveLength(1);
    expect(screen.getByLabelText('Pregunta al proyecto').closest('[hidden]')).not.toBeNull();
    // La columna de proyectos sigue a la vista: el documento se abrió desde ahí.
    expect(screen.getByLabelText('Nuevo proyecto').closest('aside')?.hidden).toBe(false);
    // Sin el título «Proyectos» repetido y sin recuadros alrededor de los botones.
    expect(screen.queryByRole('heading', { name: 'Proyectos' })).toBeNull();
    expect(screen.getByTitle('Crear proyecto').className).not.toContain('border');
    const trash = screen.getByRole('button', { name: /Quitar paper\.pdf/ });
    expect(trash.className).toContain('border-transparent');

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar documento' }));
    expect(screen.getByLabelText('Pregunta al proyecto').closest('[hidden]')).toBeNull();
  });

  it('dice debajo de la respuesta que buscó en local y quién la redactó', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockImplementation(async (_id, _q, onToken) => {
      onToken('Hola.');
      return { answerId: 'a', model: 'deepseek-flash', noResults: false, error: null, sources: [] };
    });
    render(<ProjectsPanel model="deepseek-flash" modelLabel="DeepSeek V4.1 Flash" />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿De qué trata?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    expect(await screen.findByText('Búsqueda local · respondió DeepSeek V4.1 Flash en la nube')).toBeTruthy();
  });

  it('el botón de parar corta la respuesta y deja lo que llegó', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockImplementation((_id, _q, onToken, _model, signal) => new Promise((_resolve, reject) => {
      onToken('Parcial');
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    render(<ProjectsPanel />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿De qué trata?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Detener la respuesta' }));
    expect(await screen.findByText('Detenida.')).toBeTruthy();
    expect(screen.getByText('Parcial')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Enter con una respuesta en curso no lanza otra pregunta encima', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockImplementation(() => new Promise<AskResult>(() => {}));
    render(<ProjectsPanel />);
    const box = await screen.findByLabelText('Pregunta al proyecto');
    fireEvent.change(box, { target: { value: '¿Primera?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(askProject).toHaveBeenCalledTimes(1));
    fireEvent.change(box, { target: { value: '¿Segunda?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await act(async () => {});
    expect(askProject).toHaveBeenCalledTimes(1);
  });

  it('el fallo de indexado se explica en castellano y con los documentos que fallaron', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'a.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'failed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null,
      latest_job: { id: 'j', status: 'failed', chunk_count: 0, error: '2 document(s) failed to index or produced no chunks: a.pdf, b.pdf' },
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    render(<ProjectsPanel />);
    expect(await screen.findByText('No se pudieron indexar 2 documentos: a.pdf, b.pdf')).toBeTruthy();
  });

  it('un Markdown de la colección se abre formateado, sin visor de PDF ni página', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(fetchProjectSourceFile).mockResolvedValue(new Blob(['# Protocolo\n\n| Rol | Persona |\n|---|---|\n| Coordinadora | Marta |'], { type: 'text/plain' }));
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:md'), revokeObjectURL: vi.fn() });
    render(<ProjectsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver notas.md' }));
    expect(await screen.findByRole('heading', { name: 'Protocolo' })).toBeTruthy();
    expect(document.querySelector('table')).not.toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.queryByText('p. 1')).toBeNull();
  });

  it('abrir un chat desde Recientes pinta sus preguntas, con quién respondió cada vez', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(listProjectAnswers).mockResolvedValue({ answers: [{ id: 'ans_1', question: '¿Qué mide?', answer: 'Mide X.', model: 'deepseek-flash',
      created_at: '', citations: [{ source_id: 's1', document: 'paper.pdf', pages: [2, 5], best_page: 5 }] }] });
    render(<ProjectsPanel describeModel={(id) => ({ label: id === 'deepseek-flash' ? 'DeepSeek V4.1 Flash' : id, cloud: true })} />);
    // Abrir el proyecto empieza un chat nuevo: no carga preguntas de nadie.
    expect(await screen.findByText('El índice está listo para preguntar.')).toBeTruthy();
    expect(listProjectAnswers).not.toHaveBeenCalled();
    act(() => openProjectChat('p1', 'c1'));
    expect(await screen.findByText('¿Qué mide?')).toBeTruthy();
    expect(listProjectAnswers).toHaveBeenCalledWith('p1', 'c1');
    expect(screen.getByText('Mide X.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'paper.pdf p. 5' })).toBeTruthy();
    expect(screen.getByText('Búsqueda local · respondió DeepSeek V4.1 Flash en la nube')).toBeTruthy();
  });

  it('cada chat nuevo manda su propia conversación y vacía la charla', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockResolvedValue({ answerId: 'a', model: 'm', noResults: false, error: null, sources: [] });
    render(<ProjectsPanel />);
    const ask = async (question: string) => {
      const box = await screen.findByLabelText('Pregunta al proyecto');
      fireEvent.change(box, { target: { value: question } });
      fireEvent.submit(box.closest('form')!);
      expect(await screen.findByText(question)).toBeTruthy();
      await waitFor(() => expect(screen.getByLabelText('Pregunta al proyecto')).toBeTruthy());
    };
    await screen.findByText('El índice está listo para preguntar.');
    await ask('¿Primera del chat uno?');
    await ask('¿Segunda del chat uno?');
    await waitFor(() => expect(askProject).toHaveBeenCalledTimes(2));
    const first = vi.mocked(askProject).mock.calls[0]?.[5];
    expect(first).toBeTruthy();
    expect(vi.mocked(askProject).mock.calls[1]?.[5]).toBe(first);
    // La lista de Recientes se refresca al cerrar cada respuesta.
    await waitFor(() => expect(listProjectConversations).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Nuevo chat/ }));
    expect(screen.queryByText('¿Primera del chat uno?')).toBeNull();
    await ask('¿Primera del chat dos?');
    await waitFor(() => expect(askProject).toHaveBeenCalledTimes(3));
    expect(vi.mocked(askProject).mock.calls[2]?.[5]).not.toBe(first);
    expect(listProjectAnswers).not.toHaveBeenCalled();
  });

  it('minimizar la columna de proyectos la saca entera y queda plegada también al volver', async () => {
    localStorage.removeItem('daimon.projects.asideCollapsed');
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    const { unmount } = render(<ProjectsPanel />);
    expect(await screen.findByLabelText('Nuevo proyecto')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Minimizar proyectos' });
    // El botón vive en el encabezado de la charla, no en la columna: plegada no queda una barra vacía.
    expect(toggle.closest('header')).not.toBeNull();
    expect(toggle.closest('aside')).toBeNull();
    fireEvent.click(toggle);
    expect(document.querySelector('aside')?.hidden).toBe(true);
    unmount();
    render(<ProjectsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Expandir proyectos' }));
    expect(document.querySelector('aside')?.hidden).toBe(false);
    localStorage.removeItem('daimon.projects.asideCollapsed');
  });

  it('con la columna plegada y un documento al costado, un clic en el encabezado la trae', async () => {
    localStorage.setItem('daimon.projects.asideCollapsed', '1');
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(askProject).mockResolvedValue({ answerId: 'a', model: 'm', noResults: false, error: null,
      sources: [{ sourceId: 's1', document: 'paper.pdf', pages: [4, 7], bestPage: 7 }] });
    vi.mocked(fetchProjectSourceFile).mockResolvedValue(new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:split'), revokeObjectURL: vi.fn() });
    render(<ProjectsPanel />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿Qué dice?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    fireEvent.click(await screen.findByRole('button', { name: /paper\.pdf\s*p\. 7/ }));
    expect((await screen.findByRole('complementary', { name: 'Documento paper.pdf' })).getAttribute('data-viewer-mode')).toBe('split');
    const aside = () => screen.getByLabelText('Nuevo proyecto').closest('aside');
    expect(aside()?.hidden).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Expandir proyectos' }));
    expect(aside()?.hidden).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar proyectos' }));
    expect(aside()?.hidden).toBe(true);
    localStorage.removeItem('daimon.projects.asideCollapsed');
  });

  it('el encabezado dice de qué proyecto se habla y «Nuevo chat» espera a que haya charla', async () => {
    localStorage.removeItem('daimon.projects.asideCollapsed');
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    render(<ProjectsPanel />);
    const header = await screen.findByRole('banner');
    await waitFor(() => expect(within(header).getByText('Tesis')).toBeTruthy());
    const fresh = within(header).getByRole('button', { name: /Nuevo chat/ }) as HTMLButtonElement;
    expect(fresh.disabled).toBe(true);
  });

  it('el selector del encabezado pasa de preguntar (RAG) a Estudio y vuelve sin perder lo escrito', async () => {
    localStorage.removeItem('daimon.projects.asideCollapsed');
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    render(<ProjectsPanel />);
    const box = await screen.findByLabelText('Pregunta al proyecto');
    fireEvent.change(box, { target: { value: 'a medio escribir' } });

    fireEvent.click(await screen.findByRole('radio', { name: 'Estudio' }));
    expect(box.closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Armar/ }).closest('[hidden]')).toBeNull();
    // Estudio no tiene chats: «Nuevo chat» no aparece.
    expect(screen.queryByRole('button', { name: /Nuevo chat/ })).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Preguntar' }));
    expect(box.closest('[hidden]')).toBeNull();
    expect((screen.getByLabelText('Pregunta al proyecto') as HTMLTextAreaElement).value).toBe('a medio escribir');
  });

  it('accepts PDF and text uploads', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    render(<ProjectsPanel />);
    const input = (await screen.findByLabelText('Subir fuente')) as HTMLInputElement;
    expect(input.accept).toContain('.pdf');
    expect(input.accept).toContain('.md');
  });

  it('uploads a PDF and refuses other types client-side', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    vi.mocked(uploadProjectSource).mockResolvedValue({ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'ready', created_at: '' });
    render(<ProjectsPanel />);
    const input = (await screen.findByLabelText('Subir fuente')) as HTMLInputElement;

    const pdf = new File(['%PDF-1.4'], 'paper.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [pdf] } });
    await waitFor(() => expect(uploadProjectSource).toHaveBeenCalledWith('p1', pdf));

    const docx = new File(['x'], 'deck.docx', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [docx] } });
    expect((await screen.findByRole('alert')).textContent).toContain('PDF, TXT o Markdown');
    expect(uploadProjectSource).toHaveBeenCalledTimes(1);
  });

  it('si un documento falla, los demás entran y se indexan, y dice cuál falló', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    vi.mocked(uploadProjectSource).mockImplementation(async (_id, file) => {
      if (file.name === 'roto.pdf') throw new Error('el PDF está dañado');
      return { id: file.name, original_name: file.name, media_type: 'application/pdf', size_bytes: 9, status: 'ready', created_at: '' };
    });
    render(<ProjectsPanel />);
    const files = ['uno.pdf', 'roto.pdf', 'tres.pdf'].map((name) => new File(['%PDF'], name, { type: 'application/pdf' }));

    fireEvent.change(await screen.findByLabelText('Subir fuente'), { target: { files } });

    await waitFor(() => expect(indexProject).toHaveBeenCalledTimes(1));
    // Recién cuando terminó todo (las recargas limpian los avisos) tiene que seguir a la vista.
    await waitFor(() => expect((screen.getByLabelText('Subir fuente') as HTMLInputElement).disabled).toBe(false));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('roto.pdf');
    expect(alert.textContent).toContain('el PDF está dañado');
    expect(uploadProjectSource).toHaveBeenCalledTimes(3);
  });

  it('si no se sube ninguno no pide indexar', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    vi.mocked(uploadProjectSource).mockRejectedValue(new Error('sin espacio'));
    render(<ProjectsPanel />);

    fireEvent.change(await screen.findByLabelText('Subir fuente'), { target: { files: [new File(['%PDF'], 'uno.pdf', { type: 'application/pdf' })] } });

    expect((await screen.findByRole('alert')).textContent).toContain('sin espacio');
    expect(indexProject).not.toHaveBeenCalled();
  });

  it('un chat que no se pudo cargar lo dice: vacío parecía perdido', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: null, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    vi.mocked(listProjectAnswers).mockRejectedValue(new Error('el host no respondió'));
    render(<ProjectsPanel />);
    await screen.findByLabelText('Subir fuente');

    act(() => openProjectChat('p1', 'c1'));

    expect((await screen.findByRole('alert')).textContent).toContain('No pude cargar ese chat');

    // El siguiente carga bien: el aviso del anterior no queda pegado.
    vi.mocked(listProjectAnswers).mockResolvedValue({ answers: [] });
    act(() => openProjectChat('p1', 'c2'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('ignores the streamed answer of a project the user switched away from', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [
      { id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' },
      { id: 'p2', name: 'Otro', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' },
    ] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'notas.md', media_type: 'text/markdown', size_bytes: 9, status: 'indexed', created_at: '' }] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    let captured: (token: string) => void = () => {};
    let resolveAsk: (result: AskResult) => void = () => {};
    vi.mocked(askProject).mockImplementation((_id, _q, onToken) => {
      captured = onToken;
      return new Promise<AskResult>((resolve) => { resolveAsk = resolve; });
    });
    render(<ProjectsPanel />);
    fireEvent.change(await screen.findByLabelText('Pregunta al proyecto'), { target: { value: '¿De qué trata?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    captured('viejo');
    expect(await screen.findByText('viejo')).toBeTruthy();

    fireEvent.click(screen.getByText('Otro'));
    await screen.findByText('El índice está listo para preguntar.');
    // Enviar vacía la caja: con una pregunta nueva, el botón sólo sigue
    // deshabilitado si el `busy` del proyecto anterior quedó colgado.
    fireEvent.change(screen.getByLabelText('Pregunta al proyecto'), { target: { value: '¿Y este?' } });
    expect((screen.getByRole('button', { name: 'Preguntar' }) as HTMLButtonElement).disabled).toBe(false);

    captured(' tarde');
    resolveAsk({ answerId: 'a', model: 'm', noResults: false, error: null, sources: [{ sourceId: 's', document: 'old.pdf', pages: [1], bestPage: 1 }] });
    await act(async () => {});

    expect(screen.queryByText(/viejo/)).toBeNull();
    expect(screen.queryByText('old.pdf')).toBeNull();
    expect((screen.getByRole('button', { name: 'Preguntar' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('libera el input de subida al cambiar de proyecto con el poll pendiente', async () => {
    // el efecto de cambio de proyecto invalidaba la generación
    // pero solo liberaba `busy` cuando era "ask". Como el `finally` de
    // `handleUpload` tampoco limpia si el poll quedó obsoleto, el input se
    // quedaba deshabilitado para siempre al cambiar de proyecto a mitad de subida.
    vi.mocked(listProjects).mockResolvedValue({ projects: [
      { id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' },
      { id: 'p2', name: 'Otro', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' },
    ] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [] });
    // Una vez pedido, el job de p1 nunca deja de estar "running": el poll queda
    // pendiente y el cambio de proyecto pasa a ser la única vía de salida del
    // `busy`. p2 no tiene trabajo, así que allí no hay nada que seguir.
    let indexing = false;
    const base = { profile: 'monkeygrab', corpus_version: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } };
    vi.mocked(getProjectRagStatus).mockImplementation(async (id) => ({ ...base, ready: false,
      latest_job: id === 'p1' && indexing ? { id: 'j', status: 'running', chunk_count: 0, error: null } : null }));
    vi.mocked(uploadProjectSource).mockResolvedValue({ id: 's1', original_name: 'paper.pdf', media_type: 'application/pdf', size_bytes: 9, status: 'ready', created_at: '' });
    vi.mocked(indexProject).mockImplementation(async () => { indexing = true; return { id: 'j', status: 'queued', chunk_count: 0 }; });
    render(<ProjectsPanel />);
    const input = (await screen.findByLabelText('Subir fuente')) as HTMLInputElement;

    const pdf = new File(['%PDF-1.4'], 'paper.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [pdf] } });
    await waitFor(() => expect(input.disabled).toBe(true));

    fireEvent.click(screen.getByText('Otro'));

    await waitFor(() => expect(input.disabled).toBe(false));
  });

  it('al abrir un proyecto que está indexando, retoma el seguimiento hasta que queda listo', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'a.md', media_type: 'text/markdown', size_bytes: 3, status: 'pending', created_at: '' }] });
    const base = {
      profile: 'monkeygrab',
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} },
    };
    const running = { ...base, ready: false, corpus_version: null, latest_job: { id: 'j', status: 'running', chunk_count: 0, error: null } };
    const done = { ...base, ready: true, corpus_version: { id: 'c', chunk_count: 7 }, latest_job: { id: 'j', status: 'completed', chunk_count: 7, error: null } };
    vi.mocked(getProjectRagStatus).mockResolvedValueOnce(running).mockResolvedValueOnce(running).mockResolvedValue(done);
    render(<ProjectsPanel />);

    // Mientras sigue el trabajo del host, no se puede lanzar otro indexado encima.
    await waitFor(() => expect((screen.getByRole('button', { name: /Indexando/ }) as HTMLButtonElement).disabled).toBe(true));
    expect(await screen.findByText('Índice listo · 7 fragmentos', {}, { timeout: 8000 })).toBeTruthy();
    expect(indexProject).not.toHaveBeenCalled();
  }, 10000);

  it('polls rag status while indexing and surfaces a failed job', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [{ id: 's1', original_name: 'a.md', media_type: 'text/markdown', size_bytes: 3, status: 'ready', created_at: '' }] });
    const base = {
      profile: 'monkeygrab',
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} },
    };
    const failed = { ...base, ready: false, corpus_version: null, latest_job: { id: 'j', status: 'failed', chunk_count: 0, error: 'embedder died' } };
    vi.mocked(getProjectRagStatus)
      .mockResolvedValueOnce({ ...base, ready: false, corpus_version: null, latest_job: null })
      .mockResolvedValueOnce({ ...base, ready: false, corpus_version: null, latest_job: { id: 'j', status: 'running', chunk_count: 0, error: null } })
      .mockResolvedValueOnce(failed)
      .mockResolvedValue(failed);
    vi.mocked(indexProject).mockResolvedValue({ id: 'j', status: 'queued', chunk_count: 0 });
    render(<ProjectsPanel />);
    expect(await within(await screen.findByRole('complementary')).findByTitle('Tesis')).toBeTruthy();
    // El estado del proyecto se pide en un efecto que corre después de que aparece el título
    // (React 19). Si el clic llegaba antes, el sondeo se comía el primer estado (sin trabajo),
    // terminaba enseguida y el error no aparecía nunca: fallaba 2 de cada 12 con carga.
    await waitFor(() => expect(vi.mocked(getProjectRagStatus)).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /Crear índice/ }));
    // El poll usa sleeps reales de 1500 ms: con workers en paralelo el reloj
    // se estira, así que el presupuesto holgado es para la carga, no para el código.
    expect(await screen.findByText('embedder died', {}, { timeout: 15000 })).toBeTruthy();
    expect(vi.mocked(getProjectRagStatus).mock.calls.length).toBeGreaterThanOrEqual(3);
  }, 20000);

  it('quitar un documento lo borra y reindexa con los que quedan', async () => {
    vi.mocked(listProjects).mockResolvedValue({ projects: [{ id: 'p1', name: 'Tesis', description: '', rag_profile: 'monkeygrab', created_at: '', updated_at: '' }] });
    vi.mocked(listProjectSources).mockResolvedValue({ sources: [
      { id: 's1', original_name: 'a.pdf', media_type: 'application/pdf', size_bytes: 3, status: 'ready', created_at: '' },
      { id: 's2', original_name: 'b.pdf', media_type: 'application/pdf', size_bytes: 3, status: 'ready', created_at: '' },
    ] });
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: true, profile: 'monkeygrab', corpus_version: { id: 'c', chunk_count: 3 }, latest_job: null,
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: 'abc', pin_match: true, cuda: {} } });
    vi.mocked(deleteProjectSource).mockResolvedValue();
    vi.mocked(indexProject).mockResolvedValue({ id: 'j', status: 'queued', chunk_count: 0 });
    render(<ProjectsPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Quitar a.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));

    // Sin `onUndo`, el ConfirmButton aplaza la acción hasta que vence la ventana de deshacer.
    await waitFor(() => expect(deleteProjectSource).toHaveBeenCalledWith('p1', 's1'), { timeout: 8000 });
    await waitFor(() => expect(indexProject).toHaveBeenCalledWith('p1'));
  }, 10000);

  it('gives up polling a stuck index job instead of blocking the panel', async () => {
    vi.mocked(getProjectRagStatus).mockResolvedValue({ ready: false, profile: 'monkeygrab',
      corpus_version: null, latest_job: { id: 'j', status: 'running', chunk_count: 0, error: null },
      capabilities: { profile: 'monkeygrab', formats: [], retrieval: 'x', citations: true, multimodal: true },
      health: { ok: true, reason: null, commit: null, pin_match: null, cuda: {} } });
    await expect(waitForIndexJob('p1', { pollMs: 1, maxAttempts: 3 })).rejects.toThrow('no terminó a tiempo');
    expect(vi.mocked(getProjectRagStatus).mock.calls.length).toBe(3);
  });

  it('aborts the index poll without fetching once the project changed', async () => {
    await expect(waitForIndexJob('p1', { pollMs: 1, isStale: () => true })).resolves.toBeNull();
    expect(vi.mocked(getProjectRagStatus)).not.toHaveBeenCalled();
  });

});

describe('withoutFragmentMarkers', () => {
  it('quita las marcas de fragmento que el modelo mete en el texto', () => {
    expect(withoutFragmentMarkers('Queda un saldo de 4.200 euros (Fragment 9).')).toBe('Queda un saldo de 4.200 euros.');
    expect(withoutFragmentMarkers('Lo dice el acta [Fragmentos 2 y 3] y el protocolo.')).toBe('Lo dice el acta y el protocolo.');
    expect(withoutFragmentMarkers('Ver (Fragment 1, Fragment 4).')).toBe('Ver.');
  });

  it('no toca paréntesis ni corchetes normales', () => {
    expect(withoutFragmentMarkers('El sensor (modelo Gaviota-7) mide [0, 40] PSU.')).toBe('El sensor (modelo Gaviota-7) mide [0, 40] PSU.');
  });
});
