// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import { setSelectedModule } from '../hooks/useBrainTab';
import type { KernelModule, KernelState } from '../app/kernel/types';
import { CustomizePanel } from './CustomizePanel';

const toggleModule = vi.fn().mockResolvedValue(undefined);

function buildModule(): KernelModule {
  return {
    id: 'uv',
    name: 'uv',
    domain: 'uv',
    role: 'module',
    keywords: [],
    status: 'available',
    sizeBytes: 1024,
    corpusTokens: 5006,
    modelName: null,
    artifactName: null,
  };
}

vi.mock('../hooks/useKernelModules', () => ({
  useKernelModules: () => ({
    state: { engine: {} as KernelState['engine'], kernel: null, modules: [buildModule()], loadedAt: 1 },
    toggleModule,
  }),
}));

afterEach(() => {
  setSelectedModule(null);
  cleanup();
});

describe('CustomizePanel', () => {
  // 21/11: «ocultá el marketplace». Era una lista de 14 plugins escrita a mano y «Obtener»
  // no instalaba nada: anotaba el nombre en el navegador y decía «Instalado ✓».
  it('muestra los módulos del Cerebro y ningún marketplace', () => {
    render(<CustomizePanel />);

    // Sin título de página (la barra del costado ya dice dónde estás); van
    // directo los grupos por tema (uv no declara dominio: va a «Otros»).
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByRole('region', { name: 'Otros' }).textContent).toContain('uv');
    expect(screen.queryByText('Módulos del Cerebro')).toBeNull();
    expect(screen.queryByText('Los módulos del Cerebro.')).toBeNull();
    expect(screen.queryByText('Marketplace')).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Buscar plugins' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Obtener' })).toBeNull();
    expect(screen.queryByText(/plugins/i)).toBeNull();
  });

  // «Spore» es el nombre viejo, sólo del código. A la vista la cosa se llama módulo: con los dos
  // nombres en pantalla, Lucas no sabía si eran lo mismo (18/11/2026).
  it('no muestra el nombre viejo «spore»: a la vista son módulos', () => {
    const { container } = render(<CustomizePanel />);

    expect(container.textContent ?? '').not.toMatch(/spore/i);
  });

  it('un módulo seleccionado muestra su detalle en Módulos, no en otra vista', () => {
    render(<CustomizePanel />);

    act(() => {
      screen.getByText('uv').click();
    });

    expect(screen.getByRole('button', { name: 'Volver al cerebro' })).toBeTruthy();
  });

  // 28/11: «Módulo nuevo» dejó la cabecera; se crea con el «+» del grupo donde va.
  it('no hay botón en la cabecera: el «+» del grupo abre el formulario y Cancelar lo cierra', () => {
    render(<CustomizePanel />);
    expect(screen.queryByRole('button', { name: /^Módulo nuevo/ })).toBeNull();

    act(() => {
      screen.getByRole('button', { name: 'Agregar un módulo a Otros' }).click();
    });
    expect(screen.getByLabelText('De qué querés el módulo')).toBeTruthy();

    act(() => {
      screen.getByRole('button', { name: 'Cancelar' }).click();
    });
    expect(screen.queryByLabelText('De qué querés el módulo')).toBeNull();
  });

  it('no ofrece una documentación que todavía no existe', () => {
    render(<CustomizePanel />);
    expect(screen.queryByText(/próximamente/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Documentación/ })).toBeNull();
  });
});
