// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { DEFAULT_SETTINGS } from '../../hooks/useDaimonSettings';
import { ProactiveSection } from './ProactiveSection';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function mount(onTriggerProactive = vi.fn()) {
  render(
    <ProactiveSection settings={DEFAULT_SETTINGS} onUpdateSettings={() => {}} onTriggerProactive={onTriggerProactive} />,
  );
  return onTriggerProactive;
}

describe('ProactiveSection', () => {
  // Los botones de "Disparar" son para probar mientras se desarrolla: en la app
  // instalada no le sirven a nadie.
  it('en la app instalada no muestra los botones de simular', () => {
    vi.stubEnv('DEV', false);
    mount();

    expect(screen.queryByText('Simular de forma inmediata')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disparar' })).toBeNull();
    expect(screen.getByText('Pensamientos proactivos')).toBeTruthy();
  });

  it('en desarrollo los muestra y disparan el pensamiento elegido', () => {
    vi.stubEnv('DEV', true);
    const onTrigger = mount();

    const [, joke, ...rest] = screen.getAllByRole('button', { name: 'Disparar' });
    expect(rest).toHaveLength(1);
    fireEvent.click(joke!);
    expect(onTrigger).toHaveBeenCalledWith('joke');
  });

  // «debería poder configurarse más tiempo entre sugerencias».
  it('el tiempo de inactividad llega hasta 4 horas, en pocos toques', () => {
    let current = { ...DEFAULT_SETTINGS, proactiveEnabled: true, proactiveInterval: 600 };
    const view = render(
      <ProactiveSection settings={current} onUpdateSettings={(next) => { current = next; }} onTriggerProactive={() => {}} />,
    );
    for (let taps = 0; taps < 20; taps += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Aumentar tiempo de inactividad' }));
      view.rerender(
        <ProactiveSection settings={current} onUpdateSettings={(next) => { current = next; }} onTriggerProactive={() => {}} />,
      );
    }
    expect(current.proactiveInterval).toBe(240 * 60);
    expect(screen.getByDisplayValue('4 h')).toBeTruthy();
  });

  // El escaneo de drivers sólo existe en Windows: en otro sistema el interruptor no hacía nada.
  it('fuera de Windows no ofrece Drivers', () => {
    render(
      <ProactiveSection settings={{ ...DEFAULT_SETTINGS, proactiveEnabled: true }} onUpdateSettings={() => {}} onTriggerProactive={() => {}} />,
    );
    expect(screen.getByRole('switch', { name: 'Escanear Repos y código' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Escanear Drivers' })).toBeNull();
  });

  describe('el número del contador se toca y se escribe', () => {
    const on = { ...DEFAULT_SETTINGS, proactiveEnabled: true, proactiveInterval: 600, proactiveNotificationTtl: 30 };
    const type = (name: string, text: string, key?: string) => {
      const onUpdate = vi.fn();
      render(<ProactiveSection settings={on} onUpdateSettings={onUpdate} onTriggerProactive={vi.fn()} />);
      const input = screen.getByRole('textbox', { name });
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: text } });
      if (key) fireEvent.keyDown(input, { key });
      fireEvent.blur(input);
      return onUpdate;
    };

    it('los segundos de la pregunta se guardan al salir del campo', () => {
      const onUpdate = type('Duración de la pregunta, en segundos', '42');
      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ proactiveNotificationTtl: 42 }));
    });

    it('los minutos se guardan en segundos y lo de fuera de rango cae en el borde', () => {
      expect(type('Tiempo de inactividad, en minutos', '90 min')).toHaveBeenCalledWith(
        expect.objectContaining({ proactiveInterval: 5400 }),
      );
      cleanup();
      expect(type('Duración de la pregunta, en segundos', '9999')).toHaveBeenCalledWith(
        expect.objectContaining({ proactiveNotificationTtl: 180 }),
      );
    });

    it('Escape o algo sin número lo dejan como estaba', () => {
      expect(type('Duración de la pregunta, en segundos', '42', 'Escape')).not.toHaveBeenCalled();
      cleanup();
      expect(type('Duración de la pregunta, en segundos', 'abc')).not.toHaveBeenCalled();
    });
  });
});
