// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { WhisperState } from '../../app/sensesApi';
import { TranscriptionEngines } from './TranscriptionEngines';

const api = vi.hoisted(() => ({ getWhisper: vi.fn(), installWhisper: vi.fn(), activateWhisper: vi.fn(), getSense: vi.fn(), setSense: vi.fn(), getPhoneStt: vi.fn(), setPhoneStt: vi.fn(), setPhoneSttFallback: vi.fn() }));
const providers = vi.hoisted(() => ({ listProviderConnections: vi.fn(), discoverProviderModels: vi.fn() }));
const route = vi.hoisted(() => ({ setSttCloud: vi.fn() }));
vi.mock('../../app/sensesApi', () => api);
vi.mock('../../app/providerConnectionsApi', () => providers);
vi.mock('../../voice/sttRoute', () => route);

const GROQ = { id: 'pc_groq', provider: 'groq', label: 'groq', default_model: 'llama-3.3-70b-versatile', api_key_configured: true, active: false, status: 'available', model_count: 3, tags: {} };

const model = (id: string, label: string, installed: boolean, download: WhisperState['models'][number]['download'] = null) => ({
  id, label, size_mb: id === 'medium' ? 1533 : 488, installed, download,
});
const state = (over: Partial<WhisperState> = {}): WhisperState => ({
  chosen: 'small', running: 'small', restarting: false, restart_error: null,
  models: [model('small', 'Small', true), model('medium', 'Medium', false)],
  ...over,
});
const DOWNLOADING = state({ models: [model('small', 'Small', true), model('medium', 'Medium', false, { state: 'downloading', percent: 10, error: null })] });

beforeEach(() => {
  api.getWhisper.mockResolvedValue(state());
  api.getSense.mockResolvedValue({ target: 'local', model: null, available: true });
  api.getPhoneStt.mockResolvedValue(PHONE_FOLLOWS);
  providers.listProviderConnections.mockResolvedValue({ connections: [] });
  providers.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  cleanup();
});

const PHONE_FOLLOWS = { follows_pc: true, route: { target: 'local', model: null, available: true }, fallback: 'none' };

const tile = () => screen.getByRole('button', { name: /^whisper\.cpp/ });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('TranscriptionEngines: la cajita de whisper.cpp', () => {
  it('dice el modelo que anda de verdad y lista los modelos con su estado', async () => {
    render(<TranscriptionEngines />);
    fireEvent.click(tile());
    await waitFor(() => expect(tile().textContent).toContain('Small · andando'));
    const box = tile().closest('[data-engine-open]') as HTMLElement;
    expect(within(box).getByText('Small').parentElement!.textContent).toContain('instalado');
    expect(within(box).getByText('Medium').parentElement!.textContent).toContain('1,5 GB');
    // El que anda no tiene botón: está en uso. El que falta se instala.
    expect(within(box).queryByRole('button', { name: 'Usar Small' })).toBeNull();
    expect(within(box).getByRole('button', { name: 'Instalar Medium' })).toBeTruthy();
  });

  it('sin instalar no es una falla: el punto queda gris y no naranja', async () => {
    api.getWhisper.mockResolvedValue(state({ running: null, models: [model('small', 'Small', false), model('medium', 'Medium', false)] }));
    render(<TranscriptionEngines />);
    await waitFor(() => expect(tile().textContent).toContain('sin instalar'));
    expect(tile().querySelector('.bg-slate-400')).toBeTruthy();
    expect(tile().querySelector('.bg-amber-500')).toBeNull();
  });

  // "En uso" es el que anda de verdad: uno elegido que todavía no arrancó sigue ofreciendo "Usar".
  it('marca en uso el modelo que anda, no el elegido', async () => {
    api.getWhisper.mockResolvedValue(state({ chosen: 'medium', running: 'small', models: [model('small', 'Small', true), model('medium', 'Medium', true)] }));
    render(<TranscriptionEngines />);
    fireEvent.click(tile());
    expect(await screen.findByRole('button', { name: 'Usar Medium' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar Small' })).toBeNull();
  });

  it('"Usar" en uno instalado lo activa sin bajar nada', async () => {
    api.getWhisper.mockResolvedValue(state({ models: [model('small', 'Small', true), model('medium', 'Medium', true)] }));
    api.activateWhisper.mockResolvedValue(state({ chosen: 'medium', restarting: true }));
    render(<TranscriptionEngines />);
    fireEvent.click(tile());

    fireEvent.click(await screen.findByRole('button', { name: 'Usar Medium' }));

    await waitFor(() => expect(api.activateWhisper).toHaveBeenCalledWith('medium'));
    expect(api.installWhisper).not.toHaveBeenCalled();
    await waitFor(() => expect(tile().textContent).toContain('Reiniciando con Medium…'));
  });

  // Un solo clic: "Instalar" le pide al host que lo baje Y lo active. La cajita
  // sólo mira: si la persona se va de Modelos, el host igual lo deja andando.
  it('"Instalar" le encarga al host bajar y activar, y sigue el avance hasta que anda', async () => {
    api.installWhisper.mockResolvedValue(DOWNLOADING);
    render(<TranscriptionEngines />);
    fireEvent.click(tile());
    await screen.findByRole('button', { name: 'Instalar Medium' });
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole('button', { name: 'Instalar Medium' }));
    await tick(0);
    expect(api.installWhisper).toHaveBeenCalledWith('medium');
    expect(tile().textContent).toContain('Bajando Medium… 10 %');
    expect(screen.getByText('bajando… 10 %')).toBeTruthy();
    // Mientras baja no se puede pedir otra cosa.
    expect((screen.getByRole('button', { name: 'Instalar Medium' }) as HTMLButtonElement).disabled).toBe(true);

    const installed = [model('small', 'Small', true), model('medium', 'Medium', true, { state: 'done', percent: 100, error: null })];
    api.getWhisper.mockResolvedValue(state({ chosen: 'medium', restarting: true, models: installed }));
    await tick(1600);
    expect(tile().textContent).toContain('Reiniciando con Medium…');

    api.getWhisper.mockResolvedValue(state({ chosen: 'medium', running: 'medium', models: installed }));
    await tick(1600);
    expect(tile().textContent).toContain('Medium · andando');
    // Activar es trabajo del host: el panel no manda una segunda orden.
    expect(api.activateWhisper).not.toHaveBeenCalled();
  });

  it('si la descarga falla, no activa nada, dice el motivo y deja de preguntar', async () => {
    const broken = state({ models: [model('small', 'Small', true), model('medium', 'Medium', false, { state: 'error', percent: 10, error: 'sin red' })] });
    api.installWhisper.mockResolvedValue(DOWNLOADING);
    render(<TranscriptionEngines />);
    fireEvent.click(tile());
    await screen.findByRole('button', { name: 'Instalar Medium' });
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole('button', { name: 'Instalar Medium' }));
    await tick(0);
    api.getWhisper.mockResolvedValue(broken);
    await tick(1600);

    expect(tile().textContent).toContain('No se pudo bajar Medium: sin red');
    expect(api.activateWhisper).not.toHaveBeenCalled();
    // Se puede reintentar: el botón vuelve a estar disponible.
    expect((screen.getByRole('button', { name: 'Instalar Medium' }) as HTMLButtonElement).disabled).toBe(false);
    const calls = api.getWhisper.mock.calls.length;
    await tick(5000);
    expect(api.getWhisper.mock.calls.length).toBe(calls);
  });

  // El rechazo se tragaba: `failed` no pintaba nada cuando ya había estado.
  it('si el host rechaza el cambio, la cajita dice por qué y no finge que cambió', async () => {
    api.getWhisper.mockResolvedValue(state({ models: [model('small', 'Small', true), model('medium', 'Medium', true)] }));
    api.activateWhisper.mockRejectedValue(new Error('whisper is already restarting'));
    render(<TranscriptionEngines />);
    fireEvent.click(tile());

    fireEvent.click(await screen.findByRole('button', { name: 'Usar Medium' }));

    expect(await screen.findByText('No se pudo cambiar: whisper is already restarting')).toBeTruthy();
    expect(tile().textContent).toContain('Small · andando');
    // Un cambio que sí sale limpia el aviso.
    api.activateWhisper.mockResolvedValue(state({ chosen: 'medium', running: 'medium', models: [model('small', 'Small', true), model('medium', 'Medium', true)] }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar Medium' }));
    await waitFor(() => expect(screen.queryByText(/No se pudo cambiar/)).toBeNull());
  });

  it('con un host que no conoce el endpoint, no ofrece nada que instalar', async () => {
    api.getWhisper.mockRejectedValue(new Error('Request failed: HTTP 404'));
    render(<TranscriptionEngines />);
    await waitFor(() => expect(tile().textContent).toContain('el host no informa el modelo'));
    expect(screen.queryByRole('button', { name: /Instalar|Usar/ })).toBeNull();
  });
});

describe('TranscriptionEngines: la cajita Nube', () => {
  const cloudTile = () => screen.getByRole('button', { name: /^Nube/ });

  beforeEach(() => {
    providers.listProviderConnections.mockResolvedValue({ connections: [GROQ] });
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['llama-3.3-70b-versatile', 'whisper-large-v3', 'whisper-large-v3-turbo'] });
  });

  it('sin proveedores conectados lo dice y manda a Modelos', async () => {
    providers.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('sin proveedor conectado'));
    fireEvent.click(cloudTile());
    expect(screen.getByText(/Conectá un proveedor en Modelos/)).toBeTruthy();
  });

  // DeepSeek conectado no transcribe: la cajita no lo ofrece como si sirviera.
  it('con proveedores que no transcriben lo dice, en vez de ofrecer sus modelos de chat', async () => {
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['deepseek-flash', 'deepseek-v4-pro'] });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('ningún proveedor con transcripción'));
    fireEvent.click(cloudTile());

    expect(screen.getByText(/Ninguno de tus proveedores conectados tiene modelos de transcripción/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar' })).toBeNull();
  });

  it('si el host rechaza el motor (lo probó y no anda), dice el motivo y no cambia nada', async () => {
    api.setSense.mockRejectedValue(new Error('groq no acepta ese modelo para transcripción (respondió 400).'));
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    fireEvent.click(cloudTile());
    fireEvent.click(await screen.findByRole('button', { name: /Modelo de transcripción/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'whisper-large-v3 · Groq' }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    expect(await screen.findByText('groq no acepta ese modelo para transcripción (respondió 400).')).toBeTruthy();
    expect(route.setSttCloud).not.toHaveBeenCalled();
    expect(cloudTile().textContent).not.toContain('en uso');
  });

  // El audio del micrófono sale de la máquina: lo elige la persona, con un modelo que transcribe.
  it('ofrece sólo los modelos que transcriben, y "Usar" lo guarda en el host y le avisa al dictado', async () => {
    api.setSense.mockResolvedValue({ target: 'pc_groq', model: 'whisper-large-v3-turbo', available: true });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    // Local en uso: whisper.cpp es el motor en uso, la nube no.
    expect(tile().closest('div')!.querySelector('.bg-emerald-500')).not.toBeNull();
    fireEvent.click(cloudTile());
    // Sin rótulo que repita lo que dice el selector, y sin aviso mientras no esté en uso.
    expect(screen.queryByText('Elegí el modelo.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Qué es «Nube»' })).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /Modelo de transcripción/ }));
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['whisper-large-v3 · Groq', 'whisper-large-v3-turbo · Groq']));
    fireEvent.click(screen.getByRole('option', { name: 'whisper-large-v3-turbo · Groq' }));
    expect(api.setSense).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    await waitFor(() => expect(api.setSense).toHaveBeenCalledWith('stt', 'pc_groq', 'whisper-large-v3-turbo', null));
    await waitFor(() => expect(route.setSttCloud).toHaveBeenCalledWith(true));
    // A quién se manda no ocupa la cajita: está detrás del «!» de al lado del nombre.
    expect(screen.queryByText('El audio del micrófono se manda a Groq.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Nube»' }));
    expect(screen.getByRole('dialog').textContent).toContain('El audio del micrófono se manda a Groq.');
    expect(cloudTile().textContent).toContain('en uso · Groq');
  });

  it('con la nube en uso, la nube dice a quién va el audio, y whisper.cpp ofrece volver al oído local', async () => {
    api.getSense.mockResolvedValue({ target: 'pc_groq', model: 'whisper-large-v3-turbo', available: true });
    api.setSense.mockResolvedValue({ target: 'local', model: null, available: true });
    render(<TranscriptionEngines />);
    // Arranca cerrado, como los proveedores de Modelos: cuál se usa lo dice el punto de la cajita.
    await waitFor(() => expect(screen.getByRole('button', { name: /^Nube/ }).textContent).toContain('en uso'));
    expect(document.querySelector('[data-engine-open]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Nube/ }));
    // A quién se manda no ocupa la cajita: está detrás del «!» de al lado del nombre.
    expect(screen.queryByText('El audio del micrófono se manda a Groq.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Nube»' }));
    expect(screen.getByRole('dialog').textContent).toContain('El audio del micrófono se manda a Groq.');
    // whisper.cpp sigue andando, pero no es el motor en uso.
    expect(tile().closest('div')!.querySelector('.bg-emerald-500')).toBeNull();

    fireEvent.click(tile());
    expect(screen.queryByRole('button', { name: 'Usar Small' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Usar el oído local' }));

    await waitFor(() => expect(api.setSense).toHaveBeenCalledWith('stt', 'local', null, undefined));
    await waitFor(() => expect(route.setSttCloud).toHaveBeenCalledWith(false));
  });

  it('si la conexión elegida ya no está, no afirma que el audio se manda', async () => {
    api.getSense.mockResolvedValue({ target: 'pc_borrada', model: 'whisper-1', available: false });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('la conexión elegida ya no está'));
    expect(screen.queryByText(/se manda a/)).toBeNull();
  });

  it('si el host rechaza la elección, no le avisa al dictado y dice por qué', async () => {
    api.setSense.mockRejectedValue(new Error('unknown provider connection'));
    render(<TranscriptionEngines />);
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    fireEvent.click(cloudTile());
    fireEvent.click(await screen.findByRole('button', { name: /Modelo de transcripción/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'whisper-large-v3 · Groq' }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    expect(await screen.findByText('unknown provider connection')).toBeTruthy();
    expect(route.setSttCloud).not.toHaveBeenCalled();
  });
});

describe('TranscriptionEngines: la cajita del teléfono (20/12)', () => {
  const phoneTile = () => screen.getByRole('button', { name: /^Teléfono/ });

  it('sin elegir nada dice que sigue a la PC, y adentro ofrece el respaldo sin Google por defecto', async () => {
    render(<TranscriptionEngines />);
    await waitFor(() => expect(phoneTile().textContent).toContain('igual que la PC'));
    fireEvent.click(phoneTile());
    expect((await screen.findByRole('button', { name: /Oído del teléfono/ })).textContent).toContain('Igual que la PC');
    expect(screen.getByRole('button', { name: /Si la PC no está/ }).textContent).toContain('No dictar');
  });

  it('elegir un modelo de API para el teléfono lo guarda en su ruta y no toca el oído de la PC', async () => {
    providers.listProviderConnections.mockResolvedValue({ connections: [GROQ] });
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['whisper-large-v3', 'llama-3.3-70b-versatile'] });
    api.setPhoneStt.mockResolvedValue({ follows_pc: false, route: { target: 'pc_groq', model: 'whisper-large-v3', available: true }, fallback: 'none' });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(phoneTile().textContent).toContain('igual que la PC'));
    fireEvent.click(phoneTile());
    fireEvent.click(await screen.findByRole('button', { name: /Oído del teléfono/ }));
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Igual que la PC', 'Whisper de la PC', 'whisper-large-v3 · Groq']));
    fireEvent.click(screen.getByRole('option', { name: 'whisper-large-v3 · Groq' }));

    await waitFor(() => expect(api.setPhoneStt).toHaveBeenCalledWith('pc_groq', 'whisper-large-v3'));
    expect(api.setSense).not.toHaveBeenCalled();
    await waitFor(() => expect(phoneTile().textContent).toContain('whisper-large-v3'));
  });

  it('el respaldo de Android dice que el audio pasa por Google', async () => {
    api.setPhoneSttFallback.mockResolvedValue({ ...PHONE_FOLLOWS, fallback: 'android' });
    render(<TranscriptionEngines />);
    await waitFor(() => expect(phoneTile().textContent).toContain('igual que la PC'));
    fireEvent.click(phoneTile());
    fireEvent.click(await screen.findByRole('button', { name: /Si la PC no está/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Android (pasa por Google)' }));

    await waitFor(() => expect(api.setPhoneSttFallback).toHaveBeenCalledWith('android'));
  });
});
