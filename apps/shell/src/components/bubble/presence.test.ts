import { describe, expect, it } from 'vitest';

import { KEYPAD_GAP_FROM_CENTER } from '../screenoverlay/keypad';
import { CHAT_ORB_BLOCK, PRESENCE_MONITOR_SIZE, SCREEN_COMPACT_SIZE } from './presence';

// Las cuatro caras de Daimon presente: la pantallita flotante, su copia dentro de
// la app, Ideas y Ayuda. El fuente de cada una, para ver con qué tamaño dibuja el monitor.
const sources = import.meta.glob(
  ['../ScreenOverlay.tsx', '../BubbleCompanion.tsx', '../observer/DaimonObserver.tsx', '../help/DaimonHelp.tsx'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

describe('Daimon presente: un solo tamaño', () => {
  // Pedido de Lucas (5/10): al sacar a Daimon tiene que salir del mismo tamaño que en Ideas y Ayuda.
  it('el monitor mide 72 px', () => {
    expect(PRESENCE_MONITOR_SIZE).toBe(72);
  });

  it('la pantallita, su copia en la app, Ideas y Ayuda lo dibujan con ese tamaño, no con uno propio', () => {
    expect(Object.keys(sources)).toHaveLength(4);
    for (const [file, source] of Object.entries(sources)) {
      expect(source, file).toContain('size={PRESENCE_MONITOR_SIZE}');
      // El monitor abierto no lleva un número suelto (el globito de aviso de Ideas, más chico, es otra cosa).
      expect(source, file).not.toMatch(/size=\{(72|96)\}/);
    }
  });

  it('los dos botones arrancan pegados al monitor y entran en media ventana de la pantallita', () => {
    // Una tecla mide 36 px más el borde del bloque.
    const BUTTONS_WIDTH = 38;
    expect(KEYPAD_GAP_FROM_CENTER).toBe(PRESENCE_MONITOR_SIZE / 2 + 8);
    expect(KEYPAD_GAP_FROM_CENTER + BUTTONS_WIDTH).toBeLessThan(SCREEN_COMPACT_SIZE / 2);
  });

  // El Rust (layout.rs, SCREEN_CHAT_ORB_BLOCK) estira la ventana con este mismo número.
  it('en modo chat el bloque del monitor deja el mismo aire a cada lado que antes', () => {
    expect(CHAT_ORB_BLOCK).toBe(PRESENCE_MONITOR_SIZE + 54);
  });
});
