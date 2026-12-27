// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { BubbleCompanion } from './BubbleCompanion';
import type { ProactiveNotification } from '../app/proactive';

// jsdom no trae `matchMedia` y el monitor la consulta para "reducir movimiento".
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => cleanup());

const NOTIFICATIONS: ProactiveNotification[] = [
  { id: 'a', type: 'joke', text: 'Usás pnpm.', createdAt: 0, expiresAt: 9e15 },
  { id: 'b', type: 'question', text: 'Criás alpacas.', createdAt: 0, expiresAt: 9e15, private: true },
];

describe('BubbleCompanion: un pensamiento proactivo privado va marcado', () => {
  it('un pensamiento privado pendiente va marcado: el Observador no lo lee', () => {
    renderConAvisos([NOTIFICATIONS[1]!]);
    const marked = document.querySelectorAll('[data-private]');
    expect(marked.length).toBeGreaterThan(0);
    marked.forEach((el) => expect(el.textContent).toContain('Criás alpacas.'));
  });
});

function renderConAvisos(notifications: ProactiveNotification[], extra: { onAct?: (id: string) => void; onDismiss?: (id: string) => void } = {}) {
  render(
    <BubbleCompanion
      state="idle"
      amplitude={0}
      mode="chat"
      dockedCorner="bottom-right"
      onAnchorCorner={() => {}}
      onCaptureScreen={() => {}}
      onToggleRealtimeShare={() => {}}
      onCloseDock={() => {}}
      uiTheme="light"
      onToggleUiTheme={() => {}}
      onOpenShareChat={() => {}}
      proactiveNotifications={notifications}
      onActProactive={extra.onAct}
      onDismissProactive={extra.onDismiss}
    />,
  );
}

describe('BubbleCompanion: los avisos del traje en la ventana de diálogo', () => {
  it('el aviso aparece solo, en la caja de diálogo y sin el panel «Proactivo»', () => {
    renderConAvisos([{ id: 't1', type: 'pc', text: 'El código va lento. ¿Lo recalibro?', createdAt: 0, expiresAt: 9e15, traje: { accion: 'recalibrar', papel: 'codigo' } }]);
    expect(screen.getByRole('status').textContent).toBe('El código va lento. ¿Lo recalibro?');
    expect(screen.queryByText('Proactivo')).toBeNull();
    expect(screen.queryByText('Tu PC')).toBeNull();
    expect(document.querySelector('.gb-box')).toBeTruthy();
    // El iconito de notificación sigue en el monitor.
    expect(screen.getByRole('button', { name: '1 notificaciones proactivas' })).toBeTruthy();
  });

  it('«Sí» hace lo que ofrece el traje y «No» lo descarta', () => {
    const actuar = vi.fn();
    const descartar = vi.fn();
    renderConAvisos(
      [{ id: 't1', type: 'pc', text: '¿Lo recalibro?', createdAt: 0, expiresAt: 9e15, traje: { accion: 'recalibrar', papel: 'codigo' } }],
      { onAct: actuar, onDismiss: descartar },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sí' }));
    expect(actuar).toHaveBeenCalledWith('t1');
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(descartar).toHaveBeenCalledWith('t1');
  });

  it('un aviso sin acción sólo se cierra con «Entendido»', () => {
    const descartar = vi.fn();
    renderConAvisos([{ id: 't2', type: 'pc', text: 'Reinicié el código.', createdAt: 0, expiresAt: 9e15, traje: null }], { onDismiss: descartar });
    expect(screen.queryByRole('button', { name: 'Sí' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(descartar).toHaveBeenCalledWith('t2');
  });

  it('mientras el traje trabaja, «Sí» y «No» quedan trabados', () => {
    renderConAvisos([
      { id: 't3', type: 'pc', text: 'Recalibrando…', createdAt: 0, expiresAt: 9e15, traje: { accion: 'recalibrar', papel: 'codigo' }, ocupado: true },
    ]);
    expect((screen.getByRole('button', { name: 'Sí' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'No' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tocar el monitor esconde y vuelve a mostrar la ventana', () => {
    renderConAvisos([{ id: 't4', type: 'pc', text: 'Reinicié el código.', createdAt: 0, expiresAt: 9e15, traje: null }]);
    const monitor = screen.getByRole('button', { name: '1 notificaciones proactivas' });
    fireEvent.click(monitor);
    expect(document.querySelector('.gb-box')).toBeNull();
    fireEvent.click(monitor);
    expect(document.querySelector('.gb-box')).toBeTruthy();
  });
});

describe('BubbleCompanion: las propuestas con sus opciones', () => {
  const repo = { type: 'repos' as const, title: 'TIENDA: 102 cambios', description: 'x', executable: false };
  it('un repo ofrece «Revisar» y «Ahora no»', () => {
    const actuar = vi.fn();
    const descartar = vi.fn();
    renderConAvisos([{ id: 'p1', type: 'task', text: 'TIENDA tiene cambios.', createdAt: 0, expiresAt: 9e15, propuesta: repo }], { onAct: actuar, onDismiss: descartar });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar' }));
    expect(actuar).toHaveBeenCalledWith('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    expect(descartar).toHaveBeenCalledWith('p1');
  });

  it('la limpieza con permiso ofrece «Sí, limpiá»', () => {
    renderConAvisos([{ id: 'c1', type: 'task', text: '¿Los borro?', createdAt: 0, expiresAt: 9e15, propuesta: { type: 'cleanup', title: 't', description: 'd', executable: true } }]);
    expect(screen.getByRole('button', { name: 'Sí, limpiá' })).toBeTruthy();
  });

  it('el disco o los drivers sólo avisan: «Entendido»', () => {
    renderConAvisos([{ id: 's1', type: 'task', text: 'Disco casi lleno.', createdAt: 0, expiresAt: 9e15, propuesta: { type: 'system', title: 't', description: 'd', executable: false } }]);
    expect(screen.getByRole('button', { name: 'Entendido' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Revisar' })).toBeNull();
  });
});
