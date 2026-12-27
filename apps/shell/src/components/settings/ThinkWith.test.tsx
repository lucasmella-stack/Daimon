// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { CatalogModel, ModelCatalog } from '../../app/modelCatalogApi';
import { ThinkWith, type Thinks } from './ThinkWith';

const MODEL: CatalogModel = {
  id: 'chico', name: 'Chico', does: 'Prueba.', disk_gb: 2, vram_gb: 1, ram_gb: 4, license: 'Apache-2.0', basis: 'medido',
  note: '', parts: [], capabilities: ['chat'], active: false, usable: false, installed: false, downloadable: true,
  download: null, fit: 'entra', reason: 'entra',
} as unknown as CatalogModel;

const catalog = (model: Partial<CatalogModel> = {}, rest: Partial<ModelCatalog> = {}): ModelCatalog => ({
  hardware: { gpu: null, vram_gb: 0, ram_gb: 16, free_disk_gb: 100 },
  recommended: 'chico',
  switch: null,
  models: [{ ...MODEL, ...model }],
  ...rest,
});

/** Un host de mentira: contesta el catálogo de `state`, que un POST cambia por `after`, y anota los POST. */
function host(
  state: { catalog: ModelCatalog | null },
  after: ModelCatalog | null = catalog({ download: { status: 'running', progress: 0.25 } as CatalogModel['download'] }),
) {
  const posts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(String(url));
      state.catalog = after;
      return new Response('{}', { status: 200 });
    }
    if (!state.catalog) throw new Error('sin host');
    return new Response(JSON.stringify(state.catalog), { status: 200 });
  }));
  return posts;
}

function Harness() {
  const [value, setValue] = useState<Thinks | null>(null);
  return <ThinkWith value={value} onChange={setValue} />;
}

const picked = () => screen.getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')?.textContent;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ThinkWith', () => {
  it('arranca en Nube sin ofrecer descargas; En mi PC baja el que conviene y pide que quede en uso', async () => {
    const posts = host({ catalog: catalog() });
    render(<Harness />);
    expect(picked()).toBe('Nube');
    expect(screen.queryByRole('button', { name: /Descargar/ })).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Descargar Chico' }));

    expect(await screen.findByText('bajando · 25 %')).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/\/v1\/models\/chico\/download\?use=true$/);
    expect(screen.queryByRole('button', { name: /Descargar/ })).toBeNull();
  });

  it('con un modelo ya en uso arranca en la PC, y con uno bajado ofrece usarlo', async () => {
    host({ catalog: catalog({ installed: true, active: true, usable: true }) });
    render(<Harness />);
    expect(await screen.findByText('en uso')).toBeTruthy();
    expect(picked()).toBe('En mi PC');
    cleanup();

    const posts = host({ catalog: catalog({ installed: true, usable: true }) });
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Usar Chico' }));
    await waitFor(() => expect(posts[0]).toMatch(/\/v1\/models\/chico\/use$/));
  });

  it('si el host se reinicia al ponerlo en uso no muestra una falla y lo vuelve a encontrar', async () => {
    const state: { catalog: ModelCatalog | null } = { catalog: catalog({ installed: true, usable: true }) };
    host(state, null);
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Usar Chico' }));
    await waitFor(() => expect(screen.queryByText('Chico')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    state.catalog = catalog({ installed: true, active: true, usable: true });
    expect(await screen.findByText('en uso', undefined, { timeout: 4_000 })).toBeTruthy();
  });

  it('con el host arrancando vuelve a preguntar hasta que contesta', async () => {
    const state: { catalog: ModelCatalog | null } = { catalog: null };
    host(state);
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    expect(screen.queryByText('Chico')).toBeNull();
    state.catalog = catalog();
    expect(await screen.findByText('Chico', undefined, { timeout: 4_000 })).toBeTruthy();
  });

  it('si ningún modelo entra o el cambio falló, lo dice', async () => {
    host({ catalog: catalog({ fit: 'no entra' }, { recommended: null }) });
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    expect(await screen.findByText('Ningún modelo entra en este equipo')).toBeTruthy();
    cleanup();

    host({ catalog: catalog({}, { switch: { state: 'error', to: 'chico', from: null, error: 'No se pudo bajar el motor' } }) });
    render(<Harness />);
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo bajar el motor');
  });
});
