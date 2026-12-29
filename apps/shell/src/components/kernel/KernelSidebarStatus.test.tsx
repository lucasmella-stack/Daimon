// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import type { HarbandStatus } from '../../harband/types';
import type { HealthState } from '../../hooks/useHealth';
import type { HostCloudStatus } from '../../hooks/useHost';
import type { SystemHealth } from '../../hooks/useSystemHealth';
import { KernelSidebarStatus } from './KernelSidebarStatus';
import { saveProgramSelected } from '../../app/programChoice';
import { saveTeamSelected } from '../../app/teamChoice';

const SAMPLE: SystemHealth = {
  platform: 'linux',
  supported: true,
  reason: null,
  cpu_percent: 25.4,
  memory_used_bytes: 18 * 1024 ** 3,
  memory_total_bytes: 32 * 1024 ** 3,
  gpu_name: 'NVIDIA GeForce GTX 1650',
  gpu_memory_used_mb: 3.5 * 1024,
  gpu_memory_total_mb: 4 * 1024,
  gpu_temperature_c: 47,
  gpu_reason: null,
};

function health(overrides: Partial<HealthState> = {}): HealthState {
  return {
    llm: 'up',
    llmModel: 'daimon-x-20b',
    voice: 'up',
    stt: 'down',
    llmUrl: 'http://localhost:8000/v1',
    voiceUrl: 'http://localhost:7869',
    sttUrl: 'http://localhost:8001',
    ...overrides,
  };
}

function harband(state: HarbandStatus['state'], enabled = true): HarbandStatus {
  return { enabled, state } as HarbandStatus;
}

const HARBAND = harband('connected');

function cloud(overrides: Partial<HostCloudStatus> = {}): HostCloudStatus {
  return {
    configured: true,
    backend: 'cloud',
    provider: 'anthropic',
    baseUrl: null,
    model: 'claude-sonnet',
    keyConfigured: true,
    maxTokensParam: null,
    ...overrides,
  };
}

const WHISPER = {
  chosen: 'small',
  running: 'small',
  restarting: false,
  restart_error: null,
  models: [{ id: 'small', label: 'small', size_mb: 466, installed: true, download: null }],
};

/** Lo que contesta el host a la barra: la salud del equipo, el oído, los motores y las conexiones. */
let senses: { whisper: unknown; stt: unknown; tts: unknown; connections: unknown[] };

function respond(body: SystemHealth) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.endsWith('/v1/senses/whisper')) return json(senses.whisper);
      if (url.endsWith('/v1/senses/stt')) return json(senses.stt);
      if (url.endsWith('/v1/senses/tts')) return json(senses.tts);
      if (url.endsWith('/v1/provider-connections')) return json({ connections: senses.connections });
      return json(body);
    }),
  );
}

/** La línea de un rótulo dentro de un panel: su fila entera. */
function line(panel: string, label: string): HTMLElement {
  const row = within(screen.getByRole('region', { name: panel })).getByText(label).parentElement;
  if (!row) throw new Error(`sin fila para ${label}`);
  return row;
}

beforeEach(() => {
  senses = { whisper: WHISPER, stt: { target: 'local', model: null }, tts: { target: 'local', model: null }, connections: [] };
  respond(SAMPLE);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('KernelSidebarStatus', () => {
  it('la salud del equipo: CPU, RAM y GPU con su VRAM y temperatura', async () => {
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    expect(await screen.findByText('25 %')).toBeTruthy();
    expect(line('Salud del equipo', 'RAM').textContent).toContain('18,0 / 32,0 GB');
    expect(line('Salud del equipo', 'GPU').textContent).toContain('3,5 / 4,0 GB · 47 °C');
    expect(screen.getByText('NVIDIA GeForce GTX 1650')).toBeTruthy();
  });

  it('sin nvidia-smi la GPU dice por qué, y lo demás sigue', async () => {
    respond({
      ...SAMPLE,
      gpu_name: null,
      gpu_memory_used_mb: null,
      gpu_memory_total_mb: null,
      gpu_temperature_c: null,
      gpu_reason: 'nvidia-smi no está instalado',
    });
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    expect(await screen.findByTitle('nvidia-smi no está instalado')).toBeTruthy();
    expect(line('Salud del equipo', 'GPU').textContent).toContain('sin GPU');
    expect(screen.getByText('25 %')).toBeTruthy();
  });

  it('fuera de Linux no inventa números: dice que no hay datos y el motivo va en title', async () => {
    respond({ ...SAMPLE, supported: false, reason: 'sólo Linux (win32)', cpu_percent: null });
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    const value = await screen.findByText('sin datos');
    expect(value.getAttribute('title')).toBe('sólo Linux (win32)');
    expect(screen.queryByText('CPU')).toBeNull();
  });

  it('con el host caído lo dice en vez de quedarse cargando', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"host caído"}', { status: 502 })));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    const value = await screen.findByText('sin respuesta');
    expect(value.getAttribute('title')).toBe('host caído');
  });

  it('conectado: el modelo local, la nube activa, la voz y la transcripción, con su punto de estado', () => {
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    const local = line('Conectado', 'Local');
    expect(local.textContent).toContain('daimon-x-20b');
    expect(local.querySelector('[data-status]')?.getAttribute('data-status')).toBe('up');
    // Con el logo de la marca a la vista, la nube dice el modelo; el proveedor queda en el título.
    const nube = line('Conectado', 'Nube');
    expect(nube.textContent).toContain('claude-sonnet');
    expect(nube.textContent).not.toContain('anthropic ·');
    expect(nube.querySelector('[title="anthropic · claude-sonnet"]')).toBeTruthy();
    expect(nube.querySelector('[data-provider-logo="claude"]')).toBeTruthy();
    // Sin switch: el punto ya dice si anda.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(line('Conectado', 'Voz').querySelector('[data-status]')?.getAttribute('data-status')).toBe('up');
    expect(screen.queryByText('Whisper')).toBeNull();
    const stt = line('Conectado', 'Transcripción');
    expect(stt.querySelector('[data-status]')?.getAttribute('data-status')).toBe('down');
  });

  it('voz y transcripción dicen qué modelo usan, con su logo', async () => {
    const piper = { id: 'daniela', label: 'Daniela', providerId: 'local' as const, voiceRef: 'es_AR-daniela-high' };
    render(<KernelSidebarStatus health={health({ stt: 'up' })} cloud={cloud()} harband={HARBAND} voiceProfile={piper} />);

    const stt = line('Conectado', 'Transcripción');
    expect(await within(stt).findByText('Whisper small')).toBeTruthy();
    expect(stt.querySelector('[data-provider-logo="whisper"]')).toBeTruthy();
    expect(within(stt).getByText('Whisper small').getAttribute('title')).toBe('whisper.cpp · small · listo');
    expect(within(line('Conectado', 'Voz')).getByText('Piper')).toBeTruthy();
  });

  it('el oído sin instalar no es una falla: lo dice, con el punto gris, y al instalarlo se entera sola', async () => {
    senses = { ...senses, whisper: { ...WHISPER, running: null, models: [{ ...WHISPER.models[0], installed: false }] } };
    const { rerender } = render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);

    const stt = line('Conectado', 'Transcripción');
    expect(await within(stt).findByText('sin instalar')).toBeTruthy();
    expect(stt.querySelector('[data-status]')?.getAttribute('data-status')).toBe('off');

    senses = { ...senses, whisper: WHISPER };
    rerender(<KernelSidebarStatus health={health({ stt: 'up' })} cloud={cloud()} harband={HARBAND} />);

    expect(await within(line('Conectado', 'Transcripción')).findByText('Whisper small')).toBeTruthy();
    expect(line('Conectado', 'Transcripción').querySelector('[data-status]')?.getAttribute('data-status')).toBe('up');
  });

  it('con el dictado y la voz en la nube, nombra el modelo de nube y el logo de su proveedor', async () => {
    senses = {
      ...senses,
      stt: { target: 'c1', model: 'whisper-large-v3' },
      tts: { target: 'c1', model: 'aura-2', voice: 'luna' },
      connections: [{ id: 'c1', provider: 'deepseek', label: 'DeepSeek', default_model: 'x', api_key_configured: true }],
    };
    const cloudVoice = { id: 'cloud', label: 'Nube', providerId: 'local' as const, voiceRef: 'cloud' };
    render(<KernelSidebarStatus health={health({ stt: 'up' })} cloud={cloud()} harband={HARBAND} voiceProfile={cloudVoice} />);

    const stt = line('Conectado', 'Transcripción');
    expect(await within(stt).findByText('whisper-large-v3')).toBeTruthy();
    expect(stt.querySelector('[data-provider-logo="deepseek"]')).toBeTruthy();
    expect(await within(line('Conectado', 'Voz')).findByText('aura-2')).toBeTruthy();
  });

  it('el modelo local de Daimon se nombra Daimon-O, no por el alias que sirve el host', () => {
    render(<KernelSidebarStatus health={health({ llmModel: 'daimon-charla' })} cloud={cloud()} harband={HARBAND} />);

    expect(line('Conectado', 'Local').textContent).toContain('Daimon-O');
    expect(line('Conectado', 'Local').textContent).not.toContain('daimon-charla');
  });

  it('sin nube configurada dice "sin nube" con el punto apagado, no rojo', () => {
    render(<KernelSidebarStatus health={health({ llm: 'down' })} cloud={cloud({ configured: false })} harband={HARBAND} />);

    const nube = line('Conectado', 'Nube');
    expect(nube.textContent).toContain('sin nube');
    expect(nube.querySelector('[data-status]')?.getAttribute('data-status')).toBe('off');
    expect(line('Conectado', 'Local').textContent).toContain('caído');
  });

  it('el local sin prender es una falla sólo si la charla lo usa', () => {
    const cases = [[true, 'apagado', 'off'], [false, 'caído', 'down']] as const;
    for (const [inCloud, value, dot] of cases) {
      render(<KernelSidebarStatus health={health({ llm: 'down' })} cloud={cloud()} harband={HARBAND} chatModel={{ label: 'x', cloud: inCloud }} />);
      const local = line('Conectado', 'Local');
      expect(local.textContent).toContain(value);
      expect(local.querySelector('[data-status]')?.getAttribute('data-status')).toBe(dot);
      cleanup();
    }
  });

  it('dispositivos: el hårband con su ícono de línea y el estado del dispositivo', () => {
    const { rerender } = render(<KernelSidebarStatus health={health()} cloud={null} harband={HARBAND} />);
    const row = line('Dispositivos', 'Hårband');
    expect(row.textContent).toContain('conectado');
    expect(row.querySelector('[data-status]')?.getAttribute('data-status')).toBe('up');
    // Monocromo: una máscara pintada con currentColor, no un color de marca.
    const icon = row.querySelector('.harband-line-icon');
    expect(icon).toBeTruthy();
    expect(icon?.className).toContain('text-ink-muted');

    const cases: [HarbandStatus['state'], string, string][] = [
      ['streaming', 'conectado', 'up'],
      ['discovering', 'buscando', 'checking'],
      ['error', 'error', 'down'],
      ['disabled', 'apagado', 'off'],
    ];
    for (const [state, value, dot] of cases) {
      rerender(<KernelSidebarStatus health={health()} cloud={null} harband={harband(state)} />);
      const current = line('Dispositivos', 'Hårband');
      expect(current.textContent).toContain(value);
      expect(current.querySelector('[data-status]')?.getAttribute('data-status')).toBe(dot);
    }
  });

  it('dispositivos va arriba de todo, antes de la salud del equipo', () => {
    render(<KernelSidebarStatus health={health()} cloud={null} harband={HARBAND} />);
    const devices = screen.getByText('Dispositivos');
    const team = screen.getByText('Salud del equipo');
    expect(devices.compareDocumentPosition(team) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('la preferencia encendida no alcanza: sin dispositivo el hårband no dice "conectado"', () => {
    render(<KernelSidebarStatus health={health()} cloud={null} harband={harband('disabled', true)} />);

    const row = line('Dispositivos', 'Hårband');
    expect(row.textContent).toContain('apagado');
    expect(row.textContent).not.toContain('conectado');
  });

  // "Router" de la vieja Arquitectura activa de Modelos: con qué se contesta el chat.
  it('«En uso» dice con qué contesta el chat y el editor; la regla del local va en el título y sólo con un local', () => {
    localStorage.clear();
    const deepseek = { label: 'DeepSeek V4.1 Flash', cloud: true };
    const { rerender } = render(
      <KernelSidebarStatus health={health()} cloud={cloud()} chatRoute="local_only" chatModel={deepseek} harband={HARBAND} />,
    );
    // Conectado ya no tiene la línea del chat: ahí sólo van los servicios.
    expect(within(screen.getByRole('region', { name: 'Conectado' })).queryByText('Chat')).toBeNull();
    expect(line('En uso', 'Chat').textContent).toContain('DeepSeek V4.1 Flash');
    expect(line('En uso', 'Chat').querySelector('[aria-label="Nube"]')).toBeTruthy();
    // Sin otra elección, el editor usa el mismo modelo.
    expect(line('En uso', 'Editor').textContent).toContain('DeepSeek V4.1 Flash');
    // Con un modelo de la nube, la regla del local no se nombra.
    expect(line('En uso', 'Chat').querySelector('[title^="Si el local"]')).toBeNull();

    rerender(
      <KernelSidebarStatus health={health()} cloud={cloud()} chatRoute="local_only" chatModel={{ label: 'Daimon-O', cloud: false }} harband={HARBAND} />,
    );
    expect(line('En uso', 'Chat').querySelector('[aria-label="Local"]')).toBeTruthy();
    expect(line('En uso', 'Chat').querySelector('[title="Si el local se traba: sólo local"]')).toBeTruthy();

    // Elegir el Equipo o Claude Code en el editor se ve al momento.
    act(() => saveTeamSelected(true));
    expect(line('En uso', 'Editor').textContent).toContain('Equipo');
    act(() => saveProgramSelected('claude-code'));
    expect(line('En uso', 'Editor').textContent).toContain('Claude Code');
    act(() => {
      saveProgramSelected(null);
      saveTeamSelected(false);
    });
    expect(line('En uso', 'Editor').textContent).toContain('Daimon-O');

    rerender(<KernelSidebarStatus health={health()} cloud={cloud()} chatRoute={null} chatModel={null} harband={HARBAND} />);
    expect(screen.queryByRole('region', { name: 'En uso' })).toBeNull();
  });

  // Lucas, 23/11: cada bloque de la barra es un contenedor, como los paneles del tablero, y cada dato lleva su ícono.
  it("cada bloque es un contenedor sin borde, de relleno más claro, y cada línea lleva su ícono", () => {
    render(<KernelSidebarStatus health={health()} cloud={cloud()} harband={HARBAND} />);
    for (const name of ["Salud del equipo", "Conectado", "Dispositivos"]) {
      const block = screen.getByRole("region", { name });
      expect(block.className).toContain("rounded-xl");
      // 24/11: el límite lo marca el cambio de color, no una línea.
      expect(block.className).not.toContain("border");
      expect(block.className).toContain("color-surface-raised");
    }
    const connected = screen.getByRole("region", { name: "Conectado" });
    for (const label of ["Local", "Nube", "Voz", "Transcripción"]) {
      expect(within(connected).getByText(label).parentElement?.querySelector("svg"), label).toBeTruthy();
    }
  });
});
