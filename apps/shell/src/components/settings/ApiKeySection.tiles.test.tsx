// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { ApiKeySection } from './ApiKeySection';

const api = vi.hoisted(() => ({
  listProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  activateProviderConnection: vi.fn(),
  deleteProviderConnection: vi.fn(),
  probeProviderConnection: vi.fn(),
  discoverProviderModels: vi.fn(),
  setChosenModels: vi.fn(),
  changeProviderApiKey: vi.fn(),
}));
const tagsApi = vi.hoisted(() => ({ listModelTags: vi.fn(), assignModelTag: vi.fn(), clearModelTag: vi.fn(), setModelTagMode: vi.fn() }));
const cliApi = vi.hoisted(() => ({ listCliAgents: vi.fn(), probeCliAgent: vi.fn() }));
const inbox = vi.hoisted(() => ({ sendToTerminal: vi.fn() }));

vi.mock('../../app/providerConnectionsApi', () => api);
vi.mock('../../app/modelTagsApi', () => tagsApi);
// El puesto Observador vive adentro del Equipo: sin esto le pega al host de la máquina.
vi.mock('../../app/observerApi', () => ({ getObserver: vi.fn().mockRejectedValue(new Error('sin observador')), setObserver: vi.fn() }));
vi.mock('../../app/cliAgentsApi', () => cliApi);
vi.mock('../../app/terminalInbox', () => inbox);

const DEEPSEEK = {
  id: 'conn-1', provider: 'deepseek', label: 'DeepSeek', base_url: 'https://api.deepseek.com/v1',
  default_model: 'deepseek-v4-pro', protocol: 'openai_compatible', source: 'host', active: true,
  api_key_configured: true, status: 'available', model_count: 3, tags: {},
};

beforeEach(() => {
  tagsApi.listModelTags.mockResolvedValue({ tags: { arquitecto: null, peon: null } });
  api.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
  // Sin etiquetas, el equipo en "Por defecto" se asigna solo al local: el host contesta eso.
  const local = { target: 'local', model: null, model_ref: 'local' };
  tagsApi.assignModelTag.mockResolvedValue({ tags: { arquitecto: local, peon: local } });
  cliApi.listCliAgents.mockResolvedValue({
    clis: [
      { id: 'claude-code', binary: 'claude', installed: true, install: 'curl -fsSL https://claude.ai/install.sh | bash' },
      { id: 'codex', binary: 'codex', installed: false, install: 'npm install -g --prefix ~/.local @openai/codex' },
      { id: 'opencode', binary: 'opencode', installed: true, install: 'curl -fsSL https://opencode.ai/install | bash' },
      { id: 'opencode-qwen', binary: 'opencode', installed: true },
    ],
  });
});
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  cleanup();
});

const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

describe('ApiKeySection · proveedores en cajitas', () => {
  it('cada proveedor es una cajita con su logo y su estado real', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('en uso'));
    expect(tile('DeepSeek').textContent).toContain('3 modelos');
    expect(tile('DeepSeek').querySelector('[data-provider-logo="deepseek"]')).not.toBeNull();
    expect(tile('Google Gemini').textContent).toContain('sin conectar');
    for (const name of ['Z.ai / GLM', 'Xiaomi MiMo', 'Qwen', 'OpenAI', 'OpenRouter', 'Personalizado']) {
      expect(tile(name)).toBeTruthy();
    }
  });

  it('conectar es un clic: pegar la key y Conectar la guarda, la activa y trae sus modelos', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    api.createProviderConnection.mockResolvedValue({ id: 'conn-9' });
    api.activateProviderConnection.mockResolvedValue({});
    api.discoverProviderModels.mockResolvedValue({ ok: true, models: ['gemini-pro'] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('Google Gemini').textContent).toContain('sin conectar'));
    fireEvent.click(tile('Google Gemini'));
    fireEvent.change(screen.getByPlaceholderText('API key de Google Gemini'), { target: { value: 'AIza-clave' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    await waitFor(() => expect(api.discoverProviderModels).toHaveBeenCalledWith('conn-9'));
    expect(api.createProviderConnection).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini', api_key: 'AIza-clave' }));
    expect(api.activateProviderConnection).toHaveBeenCalledWith('conn-9');
  });

  // Lucas, 24/11: abierto se estiraba a todo el ancho y corría el resto.
  it('arranca cerrado y se abre sobre su propio ancho, sin correr a las demás', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('en uso'));
    expect(tile('DeepSeek').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Probar' })).toBeNull();

    fireEvent.click(tile('DeepSeek'));
    const box = tile('DeepSeek').closest('[data-provider-open]') as HTMLElement;
    expect(box.className).not.toContain('col-span-full');
    const panel = box.querySelector('[data-provider-panel]') as HTMLElement;
    expect(panel.className).toContain('absolute');
    // Probar y Borrar van en la línea del nombre, no dentro del panel.
    const probar = within(box).getByRole('button', { name: 'Probar' });
    expect(within(panel).queryByRole('button', { name: 'Probar' })).toBeNull();
    // Probar es un ícono: la palabra va en la etiqueta que aparece al pasar el mouse (16/12).
    expect(within(probar).getByRole('tooltip', { hidden: true }).className).toContain('group-hover:opacity-100');
    // Ya conectada, la clave nueva va plegada en un ícono de la misma línea (16/12).
    expect(within(panel).queryByPlaceholderText('API key de DeepSeek')).toBeNull();
    const otraClave = within(box).getByRole('button', { name: 'Otra clave' });
    expect(otraClave.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(otraClave);
    expect(otraClave.getAttribute('aria-expanded')).toBe('true');
    expect(within(panel).getByPlaceholderText('API key de DeepSeek')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(tile('DeepSeek').getAttribute('aria-pressed')).toBe('false');

    // Tocar adentro no lo cierra; tocar afuera, sí.
    fireEvent.click(tile('DeepSeek'));
    fireEvent.mouseDown(tile('DeepSeek').closest('[data-provider-open]')!.querySelector('[data-provider-panel]')!);
    expect(tile('DeepSeek').getAttribute('aria-pressed')).toBe('true');
    fireEvent.mouseDown(tile('Google Gemini'));
    expect(tile('DeepSeek').getAttribute('aria-pressed')).toBe('false');
  });

  // Lucas, 1/10: la cajita muestra todos los modelos que trae la API, no una
  // tabla escrita a mano (DeepSeek sacó V4.1 Flash como `deepseek-flash`).
  it('abierta, muestra todos los modelos con un tilde y guarda los elegidos (16/12)', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [{ ...DEEPSEEK, chosen_models: ['deepseek-flash'] }] });
    api.discoverProviderModels.mockResolvedValue({ ok: true, models: ['deepseek-flash', 'deepseek-v4-pro'] });
    api.setChosenModels.mockImplementation(async (_id: string, models: string[]) => ({ ...DEEPSEEK, chosen_models: models }));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('en uso'));
    fireEvent.click(tile('DeepSeek'));
    const list = await screen.findByRole('group', { name: 'Modelos de DeepSeek' });
    expect(api.discoverProviderModels).toHaveBeenCalledWith('conn-1');
    // Sin casillas (16/12): se toca el nombre y aparece el tilde al lado.
    expect(within(list).queryByRole('checkbox')).toBeNull();
    const flash = within(list).getByRole('button', { name: /DeepSeek V4.1 Flash/ });
    const pro = within(list).getByRole('button', { name: /DeepSeek V4 Pro/ });
    expect(flash.getAttribute('aria-pressed')).toBe('true');
    expect(flash.querySelector('[data-tilde]')).toBeTruthy();
    expect(pro.getAttribute('aria-pressed')).toBe('false');
    expect(pro.querySelector('[data-tilde]')).toBeNull();

    fireEvent.click(pro);
    await waitFor(() => expect(api.setChosenModels).toHaveBeenCalledWith('conn-1', ['deepseek-flash', 'deepseek-v4-pro']));
    // Con cientos de modelos se busca: el buscador deja sólo los que coinciden.
    fireEvent.change(within(list).getByRole('searchbox', { name: 'Buscar modelo' }), { target: { value: 'pro' } });
    expect(within(list).queryByRole('button', { name: /DeepSeek V4.1 Flash/ })).toBeNull();
  });

  it('una conexión personalizada tiene su propia cajita, no va adentro de Personalizado (16/12)', async () => {
    const AIML = {
      ...DEEPSEEK, id: 'pc_aiml', provider: 'custom', label: 'aimlapi', base_url: 'https://api.aimlapi.com/v1',
      default_model: 'alibaba/qwen3.8-flash-next', active: false, model_count: 776,
    };
    api.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK, AIML] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('aimlapi').textContent).toContain('conectado'));
    expect(tile('aimlapi').textContent).toContain('776 modelos');
    expect(tile('Personalizado').textContent).toContain('sin conectar');
    // Abierta no trae el formulario de conectar otra: ya está conectada.
    fireEvent.click(tile('aimlapi'));
    expect(screen.queryByPlaceholderText(/https:\/\/host/)).toBeNull();
  });

  // Lucas, 18/12: la cajita de SubQ no tenía el botón que DeepSeek sí, para cargar la clave.
  it('una conexión propia tiene su llave para cambiar la clave, sin cambiar de conexión', async () => {
    const SUBQ = {
      ...DEEPSEEK, id: 'pc_subq', provider: 'custom', label: 'SubQ Savant', base_url: 'https://api.subq.test/v1',
      default_model: 'subq-savant-1.4', active: true, model_count: 7,
    };
    api.listProviderConnections.mockResolvedValue({ connections: [{ ...DEEPSEEK, active: false }, SUBQ] });
    api.changeProviderApiKey.mockResolvedValue(SUBQ);
    const synced = vi.fn();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} onHostSynced={synced} />);

    await waitFor(() => expect(tile('SubQ Savant').textContent).toContain('en uso'));
    fireEvent.click(tile('SubQ Savant'));
    const key = screen.getByRole('button', { name: 'Cambiar clave' });
    expect(key.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(key);
    const field = screen.getByPlaceholderText('Clave nueva de SubQ Savant');
    expect(field.getAttribute('type')).toBe('password');
    const save = screen.getByRole('button', { name: 'Guardar' });
    expect(save.hasAttribute('disabled')).toBe(true);

    fireEvent.change(field, { target: { value: 'sk-nueva-123' } });
    fireEvent.click(save);
    await waitFor(() => expect(api.changeProviderApiKey).toHaveBeenCalledWith('pc_subq', 'sk-nueva-123'));
    expect(api.createProviderConnection).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByPlaceholderText('Clave nueva de SubQ Savant')).toBeNull());
    expect(screen.getByText('Clave de SubQ Savant cambiada.')).toBeTruthy();
    // Estaba en uso: el resto de la app tiene que releer la nube.
    expect(synced).toHaveBeenCalled();
  });

  it('si el host rechaza la clave nueva, lo dice y deja el campo para corregirla', async () => {
    const SUBQ = { ...DEEPSEEK, id: 'pc_subq', provider: 'custom', label: 'SubQ Savant', active: false };
    api.listProviderConnections.mockResolvedValue({ connections: [SUBQ] });
    api.changeProviderApiKey.mockRejectedValue(new Error('No se pudo cambiar la clave (HTTP 400)'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('SubQ Savant').textContent).toContain('conectado'));
    fireEvent.click(tile('SubQ Savant'));
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar clave' }));
    fireEvent.change(screen.getByPlaceholderText('Clave nueva de SubQ Savant'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('No se pudo cambiar la clave (HTTP 400)')).toBeTruthy();
    expect(screen.getByPlaceholderText('Clave nueva de SubQ Savant')).toBeTruthy();
  });

  it('«Usar» es un enchufe con la palabra sólo al pasar el mouse, y enchufado cuando está en uso (16/12)', async () => {
    const OTRA = { ...DEEPSEEK, id: 'conn-2', label: 'DeepSeek 2', active: false };
    api.listProviderConnections.mockResolvedValue({ connections: [{ ...DEEPSEEK, active: false }, OTRA] });
    api.activateProviderConnection.mockResolvedValue({});
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('conectado'));
    fireEvent.click(tile('DeepSeek'));
    const plugs = await screen.findAllByRole('button', { name: 'Usar' });
    // Sin texto a la vista: la palabra va en la etiqueta que aparece al pasar el mouse.
    const label = within(plugs[0]!).getByRole('tooltip', { hidden: true });
    expect(label.textContent).toBe('Usar');
    expect(label.className).toContain('opacity-0');
    expect(label.className).toContain('group-hover:opacity-100');
    expect(plugs[0]!.getAttribute('aria-pressed')).toBe('false');

    api.listProviderConnections.mockResolvedValue({ connections: [{ ...DEEPSEEK, active: true }, OTRA] });
    fireEvent.click(plugs[0]!);
    await waitFor(() => expect(api.activateProviderConnection).toHaveBeenCalledWith('conn-1'));
    const inUse = await screen.findByRole('button', { name: 'En uso' });
    expect(inUse.getAttribute('aria-pressed')).toBe('true');
    // En uso se ve enchufado: el enchufe entra en el tomacorriente y el botón se hunde (16/12).
    expect(inUse.querySelector('[data-enchufe="adentro"]')).toBeTruthy();
    expect(plugs[1]!.querySelector('[data-enchufe="afuera"]')).toBeTruthy();
    expect(inUse.className).toContain('shadow-inner');
  });

  // Lucas, 1/10: con tantos proveedores, se busca al lado del título.
  it('el buscador deja sólo los proveedores que coinciden', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    await waitFor(() => expect(tile('Groq')).toBeTruthy());

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar proveedor' }), { target: { value: 'hugging' } });

    expect(tile('Hugging Face')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Groq/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^DeepSeek/ })).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar proveedor' }), { target: { value: 'zzz' } });
    expect(screen.getByText(/Ningún proveedor coincide/)).toBeTruthy();
  });

  it('el interruptor pasa de cajitas a lista, se recuerda, y la lista también conecta', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK] });
    const first = render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    const section = await screen.findByRole('region', { name: 'Proveedores' });
    expect(section.querySelector('[data-providers-view="grid"]')).not.toBeNull();

    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Vista de proveedores' })).getByRole('radio', { name: 'Lista' }));

    const list = section.querySelector('[data-providers-view="list"]') as HTMLElement;
    expect(list).not.toBeNull();
    // En lista no hay cajitas: sólo filas con divisorias.
    expect(list.querySelector('.deck-block')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: /^DeepSeek/ }));
    await waitFor(() => expect(within(list).getByRole('button', { name: 'Probar' })).toBeTruthy());

    first.unmount();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    const again = await screen.findByRole('region', { name: 'Proveedores' });
    expect(again.querySelector('[data-providers-view="list"]')).not.toBeNull();
  });

  it('las suscripciones van aparte, sin API key, con su estado: instalado o no', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    const group = await screen.findByRole('list', { name: 'Por suscripción' });
    // 'no instalado' también contiene 'instalado': se compara el estado entero.
    await waitFor(() => expect(within(group).getByText('Claude Code').closest('li')?.textContent).toBe('Claude CodeinstaladoProbar'));
    expect(within(group).getByText('Codex').closest('li')?.textContent).toBe('Codexno instaladoInstalar');
    // 24/11: opencode como tal, Gemini (por Antigravity desde el 13/12) y Qwen Code; el que el host no nombra dice «sin datos».
    expect(within(group).getByText('opencode')).toBeTruthy();
    expect(within(group).getByText('Gemini (Antigravity)').closest('li')?.textContent).toContain('sin datos');
    expect(within(group).getByText('Qwen Code')).toBeTruthy();
  });

  // 1/12: el host ya sabe si el programa tiene la sesión iniciada; la cajita lo dice sin probar.
  it('la cajita dice si el programa tiene la sesión iniciada, sin tocar «Probar»', async () => {
    const tileOf = async (signedIn: boolean | null) => {
      cliApi.listCliAgents.mockResolvedValue({ clis: [{ id: 'claude-code', binary: 'claude', installed: true, signedIn }] });
      api.listProviderConnections.mockResolvedValue({ connections: [] });
      const view = render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
      const text = await waitFor(() => {
        const tile = document.querySelector('[data-cli="claude-code"]');
        expect(tile?.textContent).not.toContain('sin datos');
        return tile?.textContent ?? '';
      });
      view.unmount();
      return text;
    };
    expect(await tileOf(false)).toContain('sin sesión');
    expect(await tileOf(true)).toContain('con sesión');
    expect(await tileOf(null)).toContain('instalado');
    expect(cliApi.probeCliAgent).not.toHaveBeenCalled();
  });

  // 24/11: Claude Code figuraba «instalado» con la sesión vencida.
  it('«Probar» corre el CLI de verdad y dice si tiene sesión', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    cliApi.probeCliAgent.mockResolvedValue({ id: 'claude-code', ok: false, state: 'sin sesión', detail: 'Sin sesión iniciada: OAuth session expired' });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Probar Claude Code' }));

    const tile = (await screen.findByText('sin sesión')).closest('li') as HTMLElement;
    expect(cliApi.probeCliAgent).toHaveBeenCalledWith('claude-code');
    expect(tile.getAttribute('title')).toContain('OAuth session expired');
  });

  it('«Instalar» deja el comando oficial escrito en la Terminal, sin ejecutarlo; instalado, la terminal lo abre', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Instalar Codex' }));
    expect(inbox.sendToTerminal).toHaveBeenLastCalledWith({ text: 'npm install -g --prefix ~/.local @openai/codex', run: false });

    fireEvent.click(screen.getByRole('button', { name: 'Abrir opencode en la terminal' }));
    expect(inbox.sendToTerminal).toHaveBeenLastCalledWith({ text: 'opencode', run: true });
  });

  it('si el host no dice qué CLIs hay, no inventa: sin datos', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    cliApi.listCliAgents.mockRejectedValue(new Error('host viejo'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    const group = await screen.findByRole('list', { name: 'Por suscripción' });
    await waitFor(() => expect(within(group).getByText('Codex').closest('li')?.textContent).toContain('sin datos'));
  });

  it('en lista, un clic abre el proveedor en su fila y se puede conectar desde ahí', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    await waitFor(() => expect(tile('Groq')).toBeTruthy());
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Vista de proveedores' })).getByRole('radio', { name: 'Lista' }));

    fireEvent.click(tile('Groq'));

    expect(tile('Groq').getAttribute('aria-pressed')).toBe('true');
    const row = tile('Groq').closest('[data-provider-open]') as HTMLElement;
    expect(within(row).getByPlaceholderText('API key de Groq')).toBeTruthy();
    // Y volver a cajitas deja de recordar la lista.
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Vista de proveedores' })).getByRole('radio', { name: 'Cajitas' }));
    expect(localStorage.getItem('daimon.providersView')).toBe('grid');
  });

  const connect = async (name: string, key: string) => {
    fireEvent.click(tile(name));
    fireEvent.change(screen.getByPlaceholderText(`API key de ${name}`), { target: { value: key } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
  };

  it('si el host rechaza la conexión, dice el motivo y no la da por conectada', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    api.createProviderConnection.mockRejectedValue(new Error('default_model is required'));
    const synced = vi.fn();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} onHostSynced={synced} />);
    await waitFor(() => expect(tile('Groq')).toBeTruthy());

    await connect('Groq', 'gsk_clave');

    expect(await screen.findByText('default_model is required')).toBeTruthy();
    expect(api.activateProviderConnection).not.toHaveBeenCalled();
    expect(synced).not.toHaveBeenCalled();
  });

  it('conectada pero sin catálogo: lo dice, y no vuelve a pedir el catálogo de la recién creada', async () => {
    const created = { ...DEEPSEEK, id: 'conn-9', provider: 'groq', label: 'groq', active: true };
    api.listProviderConnections.mockResolvedValueOnce({ connections: [] }).mockResolvedValue({ connections: [created] });
    api.createProviderConnection.mockResolvedValue({ id: 'conn-9' });
    api.activateProviderConnection.mockResolvedValue({});
    api.discoverProviderModels.mockRejectedValue(new Error('el proveedor no lista modelos'));
    const synced = vi.fn();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} onHostSynced={synced} />);
    await waitFor(() => expect(tile('Groq')).toBeTruthy());

    await connect('Groq', 'gsk_clave');

    expect(await screen.findByText('Conectado, pero no se pudo traer el catálogo: el proveedor no lista modelos')).toBeTruthy();
    await waitFor(() => expect(synced).toHaveBeenCalledTimes(1));
    // Una sola llamada al proveedor por la conexión nueva: el efecto no la repite.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(api.discoverProviderModels.mock.calls.filter(([id]) => id === 'conn-9')).toHaveLength(1);
  });

  it('no le pide el catálogo a una conexión sin credencial', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [{ ...DEEPSEEK, api_key_configured: false }] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('en uso'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(api.discoverProviderModels).not.toHaveBeenCalled();
  });

  // Borrar la conexión en uso deja al resto de la app creyendo que hay nube.
  it('borrar una conexión avisa al resto de la app, igual que activarla', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK] });
    api.deleteProviderConnection.mockResolvedValue(undefined);
    const synced = vi.fn();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} onHostSynced={synced} />);

    await waitFor(() => expect(tile('DeepSeek').textContent).toContain('en uso'));
    fireEvent.click(tile('DeepSeek'));
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar' }));
    expect(screen.getAllByText('¿Borrar esta conexión?').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));

    // El borrado se difiere hasta que vence la ventana de "Deshacer".
    await waitFor(() => expect(api.deleteProviderConnection).toHaveBeenCalledWith('conn-1'), { timeout: 7000 });
    await waitFor(() => expect(synced).toHaveBeenCalledTimes(1));
  }, 10000);
});
