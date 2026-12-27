// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { BottomSheet } from './BottomSheet';

// `useReducedMotion` se lee en cada render; este espía deja forzar el apagado
// de la animación sin reemplazar el resto de framer-motion. `Modal` (la pieza
// sobre la que ahora se construye `BottomSheet`) lo usa para respetar la
// preferencia del sistema.
const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock('framer-motion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('framer-motion')>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
});

describe('BottomSheet', () => {
  it('cerrado no monta nada', () => {
    render(
      <BottomSheet open={false} title="Ajustes" onClose={() => {}}>
        <p>contenido</p>
      </BottomSheet>,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('abierto es un diálogo modal con su título y su contenido', () => {
    render(
      <BottomSheet open title="Ajustes" description="Lo tuyo" onClose={() => {}}>
        <p>contenido</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Ajustes' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Lo tuyo')).toBeTruthy();
    expect(screen.getByText('contenido')).toBeTruthy();
  });

  it('cierra con Escape', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open title="Ajustes" onClose={onClose}>
        <p>c</p>
      </BottomSheet>,
    );

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cierra tocando el fondo y con su botón', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open title="Ajustes" onClose={onClose}>
        <p>c</p>
      </BottomSheet>,
    );

    fireEvent.click(screen.getAllByLabelText('Cerrar Ajustes').at(-1)!);
    // El velo es el de `Modal` (`data-testid="modal-overlay"`), la pieza que
    // aporta la hoja; el comportamiento comprobado es el mismo: tocarlo cierra.
    fireEvent.click(screen.getByTestId('modal-overlay'));

    expect(onClose).toHaveBeenCalledTimes(2);
  });

  // Un click adentro del panel no puede cerrarlo: arrastrar el slider del
  // color termina soltando el mouse fuera del control pero dentro del panel.
  it('un click dentro del panel no cierra', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open title="Ajustes" onClose={onClose}>
        <p>contenido</p>
      </BottomSheet>,
    );

    fireEvent.click(screen.getByText('contenido'));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('cerrado no deja escuchando el Escape', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <BottomSheet open title="Ajustes" onClose={onClose}>
        <p>c</p>
      </BottomSheet>,
    );
    rerender(
      <BottomSheet open={false} title="Ajustes" onClose={onClose}>
        <p>c</p>
      </BottomSheet>,
    );

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).not.toHaveBeenCalled();
  });

  // Un diálogo que se anuncia `aria-modal` tiene que sostener el foco: si el
  // Tab se escapa detrás del fondo, quien navega por teclado queda tocando una
  // pantalla que no ve.
  describe('foco', () => {
    function openWithTrigger() {
      const trigger = document.createElement('button');
      trigger.textContent = 'Abrir';
      document.body.appendChild(trigger);
      trigger.focus();

      const view = render(
        <BottomSheet open title="Ajustes" onClose={() => {}}>
          <button type="button">primero</button>
          <button type="button">último</button>
        </BottomSheet>,
      );
      return { trigger, view };
    }

    it('al abrir el foco entra al diálogo', () => {
      openWithTrigger();

      const dialog = screen.getByRole('dialog');
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it('el Tab desde el último foco vuelve al primero', () => {
      openWithTrigger();

      const dialog = screen.getByRole('dialog');
      const last = screen.getByText('último');
      last.focus();
      fireEvent.keyDown(last, { key: 'Tab' });

      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).toBe(screen.getAllByLabelText('Cerrar Ajustes').at(-1));
    });

    it('el Shift+Tab desde el primer foco vuelve al último', () => {
      openWithTrigger();

      const first = screen.getAllByLabelText('Cerrar Ajustes').at(-1)!;
      first.focus();
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });

      expect(document.activeElement).toBe(screen.getByText('último'));
    });

    it('al cerrar el foco vuelve a quien lo abrió', () => {
      const { trigger, view } = openWithTrigger();

      view.rerender(
        <BottomSheet open={false} title="Ajustes" onClose={() => {}}>
          <button type="button">primero</button>
        </BottomSheet>,
      );

      expect(document.activeElement).toBe(trigger);
      trigger.remove();
    });
  });

  // Antes la hoja traía su propio `motion-safe:animate-[...]`. Ahora el
  // movimiento lo gobierna `Modal` con `useReducedMotion`: con la preferencia
  // activa el panel aparece ya visible, sin fundido. Se comprueba el mismo
  // extremo (que la preferencia se respeta) sobre la pieza nueva.
  it('respeta prefers-reduced-motion: el panel aparece ya visible', () => {
    reducedMotion.value = true;
    render(
      <BottomSheet open title="Ajustes" onClose={() => {}}>
        <p>contenido</p>
      </BottomSheet>,
    );

    expect(screen.getByRole('dialog').style.opacity).toBe('1');
  });
});
