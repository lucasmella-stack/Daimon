import { describe, expect, it, vi } from 'vitest';

import { POINTED_FRAME, visualTokensFor } from './screenCapture';

/**
 * El techo lo fija el server, no el front: `--image-max-tokens 2048` en
 * scripts/start-llm.sh. Si un cuadro se pasa, llama-server lo achica solo —
 * y ahí la resolución la elige él, no nosotros. Estos tests amarran las dos
 * puntas para que un cambio de un lado no rompa el presupuesto del otro.
 */
const SERVER_MAX_IMAGE_TOKENS = 2048;

describe('visualTokensFor', () => {
  it('cuenta un token visual cada 32x32 px (Qwen3-VL: patch 16, merge 2)', () => {
    expect(visualTokensFor(320, 320)).toBe(100);
  });
});

describe('POINTED_FRAME: cómo viaja lo señalado', () => {
  it('toma una pantalla 1080p entera sin achicarla', () => {
    expect(POINTED_FRAME.maxWidth).toBeGreaterThanOrEqual(1920);
  });

  it('una pantalla de 1080p entra bajo el techo del server', () => {
    expect(visualTokensFor(POINTED_FRAME.maxWidth, (POINTED_FRAME.maxWidth * 9) / 16)).toBeLessThanOrEqual(SERVER_MAX_IMAGE_TOKENS);
  });

  it('no baja a calidades que arruinan los bordes de las letras', () => {
    expect(POINTED_FRAME.quality).toBeGreaterThanOrEqual(0.9);
  });
});

// El 6/10/2026, en la app real: la segunda vez que se señaló, la pantalla no había
// cambiado, el stream no mandó un cuadro nuevo y la captura quedó esperando para
// siempre. "Señalar" dejó de responder sin decir nada.
describe('waitForFrame: esperar un cuadro, pero no para siempre', () => {
  it('con un cuadro ya disponible sigue en el acto', async () => {
    const { waitForFrame } = await import('./screenCapture');
    expect(await waitForFrame({ readyState: 2 }, 1000)).toBe(true);
  });

  it('espera a que llegue el primer cuadro', async () => {
    vi.useFakeTimers();
    const { waitForFrame } = await import('./screenCapture');
    const video = { readyState: 0 };
    const waiting = waitForFrame(video, 1000);
    await vi.advanceTimersByTimeAsync(200);
    video.readyState = 4;
    await vi.advanceTimersByTimeAsync(100);
    expect(await waiting).toBe(true);
    vi.useRealTimers();
  });

  it('si el stream no manda nada, se rinde y lo dice en vez de colgarse', async () => {
    vi.useFakeTimers();
    const { waitForFrame } = await import('./screenCapture');
    const waiting = waitForFrame({ readyState: 0 }, 1000);
    await vi.advanceTimersByTimeAsync(1100);
    expect(await waiting).toBe(false);
    vi.useRealTimers();
  });
});
