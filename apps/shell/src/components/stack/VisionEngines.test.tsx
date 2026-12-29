// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { VisionEngines } from './VisionEngines';

const senses = vi.hoisted(() => ({ getVision: vi.fn(), setVision: vi.fn() }));
// El hook pide el sentido por nombre: `getSense('vision')` / `setSense('vision', destino, modelo)`.
const sensesApi = vi.hoisted(() => ({
  getSense: (sense: string) => (sense === 'vision' ? senses.getVision() : Promise.reject(new Error(sense))),
  setSense: (_sense: string, target: string, model: string | null) => senses.setVision(target, model),
}));
const providers = vi.hoisted(() => ({ listProviderConnections: vi.fn(), discoverProviderModels: vi.fn() }));
vi.mock('../../app/sensesApi', () => sensesApi);
vi.mock('../../app/providerConnectionsApi', () => providers);

const GLM = { id: 'pc_glm', provider: 'zhipu', label: 'zhipu (entorno)', default_model: 'glm-5.2', api_key_configured: true, active: false, status: 'available', model_count: 2, tags: {} };
const SIN_CLAVE = { ...GLM, id: 'pc_x', provider: 'openai', label: 'OpenAI', default_model: 'gpt-4o', api_key_configured: false };

beforeEach(() => {
  senses.getVision.mockResolvedValue({ target: 'local', model: null });
  providers.listProviderConnections.mockResolvedValue({ connections: [GLM, SIN_CLAVE] });
  providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['glm-5.2', 'glm-4.6v'] });
});
afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const openModels = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /Modelo de visión/ }));
  return screen.getAllByRole('option').map((option) => option.textContent);
};

describe('VisionEngines: con qué ve Daimon', () => {
  it('nace en local, cerrada; abierta, dice que las imágenes no salen de la máquina', async () => {
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    // El modelo local se muestra por su nombre, no por el alias que sirve el host.
    await waitFor(() => expect(tile('Local').textContent).toContain('en uso · Qwen3-VL 30B'));
    // Como los proveedores de Modelos: nada cuelga abierto al entrar.
    expect(tile('Local').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tile('Local'));
    // Que no salen de la máquina no ocupa la cajita: está en el «?» de al lado del nombre.
    expect(screen.queryByText('Las imágenes no salen de esta máquina.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Local»' }));
    expect(screen.getByRole('dialog').textContent).toBe('Las imágenes no salen de esta máquina.');
    expect(tile('Nube').textContent).toContain('disponible');
  });

  // Recién instalado con la nube, «en uso · Gemma 4 E4B» en verde nombraba un modelo que no estaba.
  it('sin modelo local encendido no dice que hay uno en uso', async () => {
    render(<VisionEngines localModel={null} />);
    await waitFor(() => expect(tile('Local').textContent).toContain('sin modelo encendido'));
    expect(tile('Local').textContent).not.toContain('en uso');
    expect(tile('Local').querySelector('.bg-emerald-500')).toBeNull();
    fireEvent.click(tile('Local'));
    expect(screen.queryByText('en uso')).toBeNull();
  });

  it('la nube ofrece los modelos de las conexiones con credencial, y sólo de esas', async () => {
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('disponible'));
    fireEvent.click(tile('Nube'));

    await waitFor(async () => expect(await openModels()).toEqual(['glm-5.2 · Z.ai / GLM', 'glm-4.6v · Z.ai / GLM']));
    expect(providers.discoverProviderModels).not.toHaveBeenCalledWith('pc_x');
  });

  // Mandar imágenes afuera es decisión de la persona, y mientras esté elegido se dice a dónde van.
  // El modal de sacar a Daimon ya los filtraba; la cajita de Visión no, y ofrecía para ver un modelo
  // que sólo habla o transcribe (el host lo rechaza recién al probarlo).
  it('los modelos de voz y de oído de un catálogo no se ofrecen para ver', async () => {
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['glm-5.2', 'glm-tts-1', 'whisper-large'] });
    render(<VisionEngines localModel="qwen3-vl" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Nube/ }));

    const offered = await openModels();

    expect(offered.some((label) => label?.includes('glm-5.2'))).toBe(true);
    expect(offered.some((label) => label?.includes('glm-tts-1'))).toBe(false);
    expect(offered.some((label) => label?.includes('whisper-large'))).toBe(false);
  });

  it('elegir un modelo de nube lo guarda en el host y avisa a quién se mandan las imágenes', async () => {
    senses.setVision.mockResolvedValue({ target: 'pc_glm', model: 'glm-4.6v' });
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('disponible'));
    fireEvent.click(tile('Nube'));
    await waitFor(async () => expect(await openModels()).toContain('glm-4.6v · Z.ai / GLM'));

    fireEvent.click(screen.getByRole('option', { name: 'glm-4.6v · Z.ai / GLM' }));

    await waitFor(() => expect(senses.setVision).toHaveBeenCalledWith('pc_glm', 'glm-4.6v'));
    // A quién se manda no ocupa la cajita: está detrás del «!» de al lado del nombre.
    expect(screen.queryByText('Las imágenes se mandan a Z.ai / GLM.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Nube»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Las imágenes se mandan a Z.ai / GLM.');
    expect(tile('Nube').textContent).toContain('en uso · Z.ai / GLM');
    expect(tile('Local').textContent).not.toContain('en uso');
  });

  it('con nube elegida, la nube dice a quién van las imágenes; "Usar" en Local vuelve a local', async () => {
    senses.getVision.mockResolvedValue({ target: 'pc_glm', model: 'glm-4.6v' });
    senses.setVision.mockResolvedValue({ target: 'local', model: null });
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('en uso'));
    fireEvent.click(tile('Nube'));
    // A quién se manda no ocupa la cajita: está detrás del «!» de al lado del nombre.
    expect(screen.queryByText('Las imágenes se mandan a Z.ai / GLM.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Nube»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Las imágenes se mandan a Z.ai / GLM.');

    fireEvent.click(tile('Local'));
    const box = tile('Local').closest('[data-engine-open]') as HTMLElement;
    fireEvent.click(within(box).getByRole('button', { name: 'Usar' }));

    await waitFor(() => expect(senses.setVision).toHaveBeenCalledWith('local', null));
    await waitFor(() => expect(tile('Local').textContent).toContain('en uso'));
  });

  it('un modelo en uso que el catálogo ya no trae se muestra igual', async () => {
    senses.getVision.mockResolvedValue({ target: 'pc_glm', model: 'glm-viejo' });
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('en uso'));
    fireEvent.click(tile('Nube'));
    expect((await screen.findByRole('button', { name: /Modelo de visión/ })).textContent).toContain('glm-viejo');
  });

  // Señal falsa a evitar: decir que las imágenes salen cuando el host las deja en local.
  it('si la conexión elegida ya no está, no afirma que las imágenes se mandan', async () => {
    senses.getVision.mockResolvedValue({ target: 'pc_borrada', model: 'glm-4.6v', available: false });
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('la conexión elegida ya no está'));
    fireEvent.click(tile('Nube'));
    expect(screen.getByText(/las imágenes se quedan en esta máquina/)).toBeTruthy();
    expect(screen.queryByText(/se mandan a/)).toBeNull();
  });

  it('sin proveedores conectados, la nube lo dice y manda a Modelos', async () => {
    providers.listProviderConnections.mockResolvedValue({ connections: [SIN_CLAVE] });
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('sin proveedor conectado'));
    fireEvent.click(tile('Nube'));
    expect(screen.getByText(/Conectá un proveedor en Modelos/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Modelo de visión/ })).toBeNull();
  });

  it('si el host rechaza el cambio, la vista no cambia y dice por qué', async () => {
    senses.setVision.mockRejectedValue(new Error('unknown provider connection'));
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Nube').textContent).toContain('disponible'));
    fireEvent.click(tile('Nube'));
    await waitFor(async () => expect(await openModels()).toContain('glm-4.6v · Z.ai / GLM'));

    fireEvent.click(screen.getByRole('option', { name: 'glm-4.6v · Z.ai / GLM' }));

    expect(await screen.findByText('unknown provider connection')).toBeTruthy();
    expect(tile('Local').textContent).toContain('en uso');
  });

  it('con un host que no informa la vista, no deja elegir nada', async () => {
    senses.getVision.mockRejectedValue(new Error('HTTP 404'));
    render(<VisionEngines localModel="qwen3-vl-30b" />);
    await waitFor(() => expect(tile('Local').textContent).toContain('el host no informa con qué ve'));
    fireEvent.click(tile('Local'));
    expect((screen.getByRole('button', { name: 'Usar' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
