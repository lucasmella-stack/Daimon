// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { describeHardware } from '../../app/hardwareText';
import { LocalBrainInfo } from './LocalBrainInfo';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LocalBrainInfo', () => {
  it('describe la máquina en una línea, con lo que haya', () => {
    expect(describeHardware({ gpu_name: 'GTX 1650', vram_gb: 4, ram_gb: 30, cpu_cores: 12, has_cuda: true })).toBe(
      'GTX 1650 · 4 GB de VRAM · 30 GB de RAM · 12 núcleos',
    );
    expect(describeHardware({ ram_gb: 8, has_cuda: false })).toBe('sin GPU · 8 GB de RAM');
  });

  it('muestra el modelo que corre y la máquina que lee del host', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ hardware: { gpu_name: 'GTX 1650', vram_gb: 4, ram_gb: 30 } }))),
    );
    render(<LocalBrainInfo modelLabel="Gemma 4 E4B" />);

    expect(screen.getByText('Gemma 4 E4B')).toBeTruthy();
    expect(await screen.findByText('GTX 1650 · 4 GB de VRAM · 30 GB de RAM')).toBeTruthy();
  });

  it('sin host todavía, lo dice en vez de quedarse mirando', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin host'); }));
    render(<LocalBrainInfo modelLabel="Gemma 4 E4B" />);

    expect(await screen.findByText(/todavía está arrancando/)).toBeTruthy();
  });
});
