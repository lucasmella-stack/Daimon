// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import { setBrainTab, useBrainTab } from '../../hooks/useBrainTab';
import { setHelpOpen, useHelpOpen } from '../../hooks/useHelpOpen';

import { BrainNav } from './BrainNav';

// Testigo del store externo: como useBrainTab vive fuera de React
// (useSyncExternalStore), la única forma de leer la pestaña vigente desde el
// test es montar un consumidor y leer lo que pinta.
function TabWitness() {
  return <span data-testid="tab-witness">{useBrainTab()}</span>;
}

afterEach(() => {
  setBrainTab('kernel');
  setHelpOpen(false);
  cleanup();
});

function HelpWitness() {
  return <span data-testid="help-witness">{useHelpOpen() ? 'abierta' : 'cerrada'}</span>;
}

describe('BrainNav', () => {
  it('con Módulos al frente sólo Módulos queda marcada, no la pestaña guardada', () => {
    setBrainTab('connectors');
    render(<BrainNav collapsed={false} activeView="customize" onSelectView={vi.fn()} />);
    const marcadas = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-current') === 'page')
      .map((b) => b.getAttribute('aria-label'));
    expect(marcadas).toEqual(['Módulos']);
  });

  // La decisión del fix: estando en `customize` (Módulos), el panel del
  // Cerebro no está en pantalla. Un clic en una pestaña del Cerebro tiene que
  // traer la vista `kernel` al frente además de elegir la pestaña, o el clic
  // no hace nada visible.
  it('un clic en Conexiones, estando en customize, pide la vista kernel y setea la pestaña', () => {
    const onSelectView = vi.fn();
    render(
      <>
        <BrainNav collapsed={false} activeView="customize" onSelectView={onSelectView} />
        <TabWitness />
      </>,
    );

    act(() => {
      screen.getByRole('button', { name: 'Conexiones' }).click();
    });

    expect(onSelectView).toHaveBeenCalledWith('kernel');
    expect(screen.getByTestId('tab-witness').textContent).toBe('connectors');
  });

  // Los módulos (spores) se mudaron enteros a Módulos: la lista y
  // "Módulo nuevo" no tienen que reaparecer acá. Test de ausencia — si
  // alguien los repone en BrainNav sin querer, esto cae.
  it('ya no tiene "Módulo nuevo" ni la lista de módulos: viven en Módulos', () => {
    render(<BrainNav collapsed={false} activeView="kernel" />);

    expect(screen.queryByRole('button', { name: 'Módulo nuevo' })).toBeNull();
    expect(screen.queryByText('Módulos')).toBeNull();
  });

  // El orden del Cerebro (Lucas, 1/10 y 28/11): Kernel, misMEM, Modelos (los modelos, los motores
  // de voz, oído y visión y el equipo de código), Conexiones y Módulos. «Agentes» y «Stack» se
  // juntaron en Modelos: no queda ninguna de las dos en la barra.
  it('va Kernel, misMEM, Modelos, Conexiones y Módulos, y el clic en Modelos setea la pestaña', () => {
    const onSelectView = vi.fn();
    render(
      <>
        <BrainNav collapsed={false} activeView="kernel" onSelectView={onSelectView} />
        <TabWitness />
      </>,
    );

    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.slice(0, 5)).toEqual(['Kernel', 'misMEM', 'Modelos', 'Conexiones', 'Módulos']);
    for (const viejo of ['Agentes', 'Stack']) {
      expect(screen.queryByRole('button', { name: viejo })).toBeNull();
    }

    act(() => {
      screen.getByRole('button', { name: 'Modelos' }).click();
    });

    expect(onSelectView).toHaveBeenCalledWith('kernel');
    expect(screen.getByTestId('tab-witness').textContent).toBe('models');
  });

  // La ayuda es una sección del Cerebro, no un botón flotante.
  it('Ayuda hace aparecer a Daimon sin cambiar de pestaña', () => {
    setBrainTab('connectors');
    render(
      <>
        <BrainNav collapsed={false} activeView="kernel" onSelectView={vi.fn()} />
        <HelpWitness />
        <TabWitness />
      </>,
    );
    act(() => screen.getByRole('button', { name: 'Ayuda' }).click());
    expect(screen.getByTestId('help-witness').textContent).toBe('abierta');
    expect(screen.getByTestId('tab-witness').textContent).toBe('connectors');
  });
});

// 19/11: Ideas y Ayuda hacen algo (no abren una pantalla): mezcladas con las secciones se leían
// como dos pantallas más.
describe('BrainNav: lo que se le pide a Daimon va aparte de las secciones', () => {
  // 22/11: el botón «Ideas» se sacó del Cerebro; las ideas viven en Ajustes → Proactividad.
  it('Ayuda está en su grupo, las secciones no, y ya no hay botón de Ideas', () => {
    render(<BrainNav collapsed={false} activeView="kernel" onSelectView={() => {}} />);
    const asks = screen.getByRole('group', { name: 'Pedirle a Daimon' });
    expect(screen.queryByRole('button', { name: 'Ideas' })).toBeNull();
    expect(within(asks).getByRole('button', { name: 'Ayuda' })).toBeTruthy();
    expect(within(asks).queryByRole('button', { name: 'Kernel' })).toBeNull();
    expect(within(asks).queryByRole('button', { name: 'Módulos' })).toBeNull();
  });
});

// 28/11: Complementos pasó a llamarse Conexiones y Personalizar, Módulos, con un ícono propio.
describe('BrainNav: los nombres de las secciones', () => {
  it('se llaman Conexiones y Módulos, y Módulos lleva su ícono de partícula', () => {
    render(<BrainNav collapsed={false} activeView="kernel" onSelectView={() => {}} />);
    expect(screen.getByRole('button', { name: 'Conexiones' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Módulos' }).querySelector('[data-modules-icon]')).toBeTruthy();
    for (const viejo of ['Complementos', 'Personalizar']) {
      expect(screen.queryByRole('button', { name: viejo })).toBeNull();
    }
  });
});
