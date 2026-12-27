// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { HealthState } from '../../hooks/useHealth';
import { VOICE_PROFILES, voiceEngineOf, type VoiceProfile } from '../../voice/index.js';
import { VoiceEngines, type StackVoice } from './VoiceEngines';

const api = vi.hoisted(() => ({ getSense: vi.fn(), setSense: vi.fn() }));
const providers = vi.hoisted(() => ({ listProviderConnections: vi.fn(), discoverProviderModels: vi.fn() }));
const cache = vi.hoisted(() => ({ clearCloudVoiceCache: vi.fn() }));
const packs = vi.hoisted(() => ({ listInstalledVoices: vi.fn() }));
vi.mock('../../voice/voicePackStorage', async (original) => ({ ...(await original<typeof import('../../voice/voicePackStorage')>()), ...packs }));
vi.mock('../../app/sensesApi', () => api);
vi.mock('../../app/providerConnectionsApi', () => providers);
// Sólo la caché es de mentira: qué modelos sirven para hablar lo decide el código real.
vi.mock('../../app/stack/cloudAudio', async (original) => ({ ...(await original<typeof import('../../app/stack/cloudAudio')>()), ...cache }));

const OPENAI = { id: 'pc_oa', provider: 'openai', label: 'openai', default_model: 'gpt-4o-mini', api_key_configured: true, active: false, status: 'available', model_count: 3, tags: {} };

beforeEach(() => {
  api.getSense.mockResolvedValue({ target: 'local', model: null, available: true });
  providers.listProviderConnections.mockResolvedValue({ connections: [] });
  providers.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
  cache.clearCloudVoiceCache.mockResolvedValue(undefined);
  packs.listInstalledVoices.mockResolvedValue(['marvin-piper', 'daniela', 'ald', 'marvin', 'mi-voz']);
});
afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

const UP = { voice: 'up' } as unknown as HealthState;
const CUSTOM: VoiceProfile = { id: 'mi-voz', label: 'Mi voz', providerId: 'local', voiceRef: 'mi-voz' };

function setup(activeId = 'marvin-piper', health: HealthState = UP, profiles: VoiceProfile[] = VOICE_PROFILES) {
  const voice: StackVoice = {
    profiles,
    activeProfile: profiles.find((p) => p.id === activeId)!,
    setProfile: vi.fn(),
    speak: vi.fn(),
  };
  render(<VoiceEngines voice={voice} health={health} />);
  return voice;
}

const tile = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const box = (name: string) => tile(name).closest('[data-engine-open]') as HTMLElement;

describe('VoiceEngines: los motores de voz en cajitas', () => {
  // Lucas, 1/10: tres voces de Piper, y la de Marvin se llama Daimon.
  it('arranca todo cerrado; Piper, abierto, muestra sus tres voces y la de Daimon en uso', () => {
    setup();
    expect(tile('Piper').textContent).toContain('en uso · Daimon');
    expect(tile('XTTS').textContent).toContain('instalado');
    // Como los proveedores de Modelos: cuál se usa lo dice la cajita, y nada cuelga abierto al entrar.
    expect(document.querySelector('[data-engine-open]')).toBeNull();
    fireEvent.click(tile('Piper'));
    const piper = box('Piper');
    expect(within(piper).getByText('Daimon')).toBeTruthy();
    expect(within(piper).getByRole('button', { name: 'Usar Daniela' })).toBeTruthy();
    expect(within(piper).getByRole('button', { name: 'Usar Ald' })).toBeTruthy();
    // La que está en uso no se "usa": se escucha.
    expect(within(piper).queryByRole('button', { name: 'Usar Daimon' })).toBeNull();
  });

  it('"Usar" elige la voz; "Escuchar" hace hablar a la que está en uso', () => {
    const voice = setup();
    fireEvent.click(tile('Piper'));
    fireEvent.click(screen.getByRole('button', { name: 'Usar Daniela' }));
    expect(voice.setProfile).toHaveBeenCalledWith('daniela');
    fireEvent.click(screen.getByRole('button', { name: /Escuchar/ }));
    expect(voice.speak).toHaveBeenCalledTimes(1);
    // Con algo que decir: un speak('') sonaría a nada y el botón parecería roto.
    expect(voice.speak).toHaveBeenCalledWith(expect.stringMatching(/\S/));
  });

  it('XTTS lista la clonada y las voces propias, y avisa que es lenta', () => {
    setup('marvin-piper', UP, [...VOICE_PROFILES, CUSTOM]);
    fireEvent.click(tile('XTTS'));
    const xtts = box('XTTS');
    expect(within(xtts).queryByText(/Lenta en CPU/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «XTTS»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Lenta en CPU');
    expect(within(xtts).getByRole('button', { name: 'Usar Marvin original (XTTS, CPU)' })).toBeTruthy();
    expect(within(xtts).getByRole('button', { name: 'Usar Mi voz' })).toBeTruthy();
    expect(within(xtts).queryByText('Daniela')).toBeNull();
  });

  it('con una voz de XTTS activa, la cajita en uso es XTTS', () => {
    setup('marvin');
    expect(tile('XTTS').textContent).toContain('en uso');
    expect(tile('Piper').textContent).not.toContain('en uso');
    expect(tile('XTTS').getAttribute('aria-pressed')).toBe('false');
  });

  it('con el servicio de voz caído, ninguna cajita dice que está en uso', () => {
    setup('marvin-piper', { voice: 'down' } as unknown as HealthState);
    expect(tile('Piper').textContent).toContain('servicio de voz caído');
    expect(tile('Piper').textContent).not.toContain('en uso');
  });

  it('las voces que no son locales no son de ningún motor de Modelos', () => {
    expect(voiceEngineOf(VOICE_PROFILES.find((p) => p.id === 'marvin-elevenlabs')!)).toBeNull();
    expect(voiceEngineOf(VOICE_PROFILES.find((p) => p.id === 'marvin-browser')!)).toBeNull();
    expect(voiceEngineOf(CUSTOM)).toBe('xtts');
  });

  it('cada voz de Piper tiene su voice pack en el repo, con el motor piper', async () => {
    const packs = import.meta.glob('/../../voice-packs/*/manifest.json', { eager: true }) as Record<string, { default: { engine: string } }>;
    const piper = VOICE_PROFILES.filter((p) => voiceEngineOf(p) === 'piper');
    expect(piper.map((p) => p.label)).toEqual(['Daimon', 'Daniela', 'Ald']);
    for (const profile of piper) {
      const path = Object.keys(packs).find((key) => key.endsWith(`/voice-packs/${profile.voiceRef}/manifest.json`));
      expect(path, profile.id).toBeTruthy();
      expect(packs[path!]!.default.engine, profile.id).toBe('piper');
    }
  });

  it('sin XTTS en la máquina no se ofrece; si es la que está en uso, se queda a la vista', async () => {
    packs.listInstalledVoices.mockResolvedValue(['marvin-piper', 'daniela', 'ald']);
    setup();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^XTTS/ })).toBeNull());
    expect(tile('Piper')).toBeTruthy();
    cleanup();
    setup('marvin');
    await waitFor(() => expect(packs.listInstalledVoices).toHaveBeenCalledTimes(2));
    expect(tile('XTTS').textContent).toContain('en uso');
  });

  it('si al arrancar todavía no contestaba, pregunta de nuevo cuando el servidor ya está', async () => {
    packs.listInstalledVoices.mockRejectedValueOnce(new Error('sin servidor')).mockResolvedValue(['marvin-piper']);
    const voice = { profiles: VOICE_PROFILES, activeProfile: VOICE_PROFILES.find((p) => p.id === 'marvin-piper')!, setProfile: vi.fn(), speak: vi.fn() };
    const view = render(<VoiceEngines voice={voice} health={{ voice: 'checking' } as unknown as HealthState} />);
    await waitFor(() => expect(packs.listInstalledVoices).toHaveBeenCalledTimes(1));
    view.rerender(<VoiceEngines voice={voice} health={UP} />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^XTTS/ })).toBeNull());
  });

  it('si el servidor no dice qué voces hay, no se esconde ninguna', async () => {
    packs.listInstalledVoices.mockRejectedValue(new Error('voices 500'));
    setup();
    await waitFor(() => expect(packs.listInstalledVoices).toHaveBeenCalled());
    expect(tile('XTTS')).toBeTruthy();
  });
});

describe('VoiceEngines: la cajita Nube', () => {
  const cloudTile = () => screen.getByRole('button', { name: /^Nube/ });

  beforeEach(() => {
    providers.listProviderConnections.mockResolvedValue({ connections: [OPENAI] });
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['gpt-4o-mini', 'tts-1', 'gpt-4o-mini-tts'] });
  });

  it('no aparece como voz de Piper ni de XTTS, y sin elegirla no está en uso', async () => {
    setup();
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    fireEvent.click(tile('Piper'));
    expect(within(box('Piper')).queryByText('Voz de nube')).toBeNull();
    fireEvent.click(tile('XTTS'));
    expect(within(box('XTTS')).queryByText('Voz de nube')).toBeNull();
  });

  it('elegir modelo y voz y tocar "Usar" lo guarda en el host y pasa a hablar el perfil de nube', async () => {
    api.setSense.mockResolvedValue({ target: 'pc_oa', model: 'gpt-4o-mini-tts', voice: 'nova', available: true });
    const voice = setup();
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    fireEvent.click(cloudTile());

    fireEvent.click(await screen.findByRole('button', { name: /Modelo de voz/ }));
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['tts-1 · OpenAI', 'gpt-4o-mini-tts · OpenAI']));
    fireEvent.click(screen.getByRole('option', { name: 'gpt-4o-mini-tts · OpenAI' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Nombre de la voz' }), { target: { value: ' nova ' } });
    expect(voice.setProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    await waitFor(() => expect(api.setSense).toHaveBeenCalledWith('tts', 'pc_oa', 'gpt-4o-mini-tts', 'nova'));
    await waitFor(() => expect(voice.setProfile).toHaveBeenCalledWith('cloud'));
    // Lo cacheado con la voz anterior de la nube ya no sirve.
    expect(cache.clearCloudVoiceCache).toHaveBeenCalledWith('cloud');
  });

  it('con el perfil de nube activo, la cajita en uso es Nube y dice a quién se manda el texto', async () => {
    api.getSense.mockResolvedValue({ target: 'pc_oa', model: 'tts-1', voice: 'alloy', available: true });
    const voice = setup('cloud');
    await waitFor(() => expect(cloudTile().textContent).toContain('en uso · OpenAI'));
    fireEvent.click(cloudTile());
    // A quién se manda no ocupa la cajita: está detrás del «!» de al lado del nombre.
    expect(screen.queryByText('Lo que dice Daimon se manda a OpenAI para convertirlo en voz.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Nube»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Lo que dice Daimon se manda a OpenAI para convertirlo en voz.');
    expect(tile('Piper').textContent).not.toContain('en uso');
    expect((screen.getByRole('textbox', { name: 'Nombre de la voz' }) as HTMLInputElement).value).toBe('alloy');
    fireEvent.click(screen.getByRole('button', { name: /Escuchar/ }));
    expect(voice.speak).toHaveBeenCalledWith(expect.stringMatching(/\S/));
  });

  it('si el host rechaza la elección, no cambia la voz que habla', async () => {
    api.setSense.mockRejectedValue(new Error('unknown provider connection'));
    const voice = setup();
    await waitFor(() => expect(cloudTile().textContent).toContain('disponible'));
    fireEvent.click(cloudTile());
    fireEvent.click(await screen.findByRole('button', { name: /Modelo de voz/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'tts-1 · OpenAI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    expect(await screen.findByText('unknown provider connection')).toBeTruthy();
    expect(voice.setProfile).not.toHaveBeenCalled();
  });

  // El 5/10 se ofreció deepseek-flash como voz: DeepSeek no habla, y la voz quedó dando error.
  it('con proveedores que no hacen voz lo dice, en vez de ofrecer sus modelos de chat', async () => {
    providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['deepseek-flash', 'deepseek-v4-pro'] });
    setup();
    await waitFor(() => expect(cloudTile().textContent).toContain('ningún proveedor con voz'));
    fireEvent.click(cloudTile());

    expect(screen.getByText(/Ninguno de tus proveedores conectados tiene modelos de voz/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usar' })).toBeNull();
  });
});
