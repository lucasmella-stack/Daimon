// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScreenActionNarration } from './ScreenActionNarration';

afterEach(cleanup);

const base = { line: 'Toco «Guardar».', active: true, confirming: false, cloud: null, onAnswer: vi.fn(), onStop: vi.fn() };

// Fases 4–5 del acompañante (§3.4): mientras actúa, la pantallita cuenta en el globo lo que hace.
describe('la pantallita cuenta lo que Daimon hace en la pantalla', () => {
  it('muestra lo que está haciendo y un botón para pararlo', () => {
    const onStop = vi.fn();
    const { getByRole } = render(<ScreenActionNarration {...base} onStop={onStop} />);

    expect(getByRole('status').textContent).toContain('Toco «Guardar».');
    fireEvent.click(getByRole('button', { name: 'Parar' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('cuando pregunta, Sí y No van a la corrida', () => {
    const onAnswer = vi.fn();
    const { getByRole } = render(<ScreenActionNarration {...base} confirming onAnswer={onAnswer} />);

    fireEvent.click(getByRole('button', { name: 'Sí' }));
    fireEvent.click(getByRole('button', { name: 'No' }));
    expect(onAnswer.mock.calls).toEqual([[true], [false]]);
  });

  it('sin pregunta no hay Sí ni No', () => {
    const { queryByRole } = render(<ScreenActionNarration {...base} />);

    expect(queryByRole('button', { name: 'Sí' })).toBeNull();
  });

  // §3.6: un indicador distinto cuando la imagen va a un proveedor de nube, con el nombre.
  it('avisa con el nombre cuando la imagen va a la nube', () => {
    const { getByText, rerender, queryByText } = render(<ScreenActionNarration {...base} />);
    expect(queryByText(/nube/)).toBeNull();

    rerender(<ScreenActionNarration {...base} cloud="deepseek-flash" />);
    expect(getByText('Mira con deepseek-flash (nube)')).toBeTruthy();
  });

  it('terminada, queda lo último que dijo sin botón de parar', () => {
    const { getByRole, queryByRole } = render(<ScreenActionNarration {...base} line="Listo." active={false} />);

    expect(getByRole('status').textContent).toContain('Listo.');
    expect(queryByRole('button', { name: 'Parar' })).toBeNull();
  });
});
