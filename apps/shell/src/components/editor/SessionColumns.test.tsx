// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { SessionColumns, minColumnWidth } from './SessionColumns';
import { SESSION_DRAG_TYPE } from './sessionDrag';
import css from '../../index.css?raw';

afterEach(cleanup);

const column = (id: string) => ({ id, render: () => <p>{`chat ${id}`}</p> });

function dataTransfer(id: string) {
  const data: Record<string, string> = { [SESSION_DRAG_TYPE]: id };
  return { types: [SESSION_DRAG_TYPE], getData: (type: string) => data[type] ?? '', dropEffect: 'none' };
}

describe('SessionColumns', () => {
  it('una columna por sesión, con una línea arrastrable entre cada par', () => {
    render(<SessionColumns columns={[column('a'), column('b'), column('c')]} />);
    expect(screen.getByText('chat a')).toBeTruthy();
    expect(screen.getByText('chat c')).toBeTruthy();
    expect(screen.getAllByRole('separator')).toHaveLength(2);
  });

  it('una columna que abre paneles pide el doble de ancho', () => {
    let report: (open: boolean) => void = () => {};
    const { container } = render(
      <SessionColumns
        columns={[{ id: 'a', render: (onPanelOpenChange) => ((report = onPanelOpenChange), <p>a</p>) }, column('b')]}
      />,
    );
    const a = container.querySelector('[data-session-column="a"]') as HTMLElement;
    expect(a.style.flex).toBe('1 1 0px');
    act(() => report(true));
    const updated = container.querySelector('[data-session-column="a"]') as HTMLElement;
    expect(updated.style.flex).toBe('2 1 0px');
  });

  it('el mínimo de cada columna se achica con cuántas hay, sin bajar de 260 px', () => {
    // Una sola: 360 px si entran. Tres en 960 px: 318 cada una, y la fila no se desplaza.
    expect(minColumnWidth(1)).toBe('max(260px, min(360px, calc(100% / 1 - 2px)))');
    expect(minColumnWidth(3)).toBe('max(260px, min(360px, calc(100% / 3 - 2px)))');
    expect(minColumnWidth(0)).toContain('100% / 1');
  });

  it('soltar una sesión arrastrada desde la lista la abre al lado', () => {
    const onDropSession = vi.fn();
    const { container } = render(<SessionColumns columns={[column('a')]} onDropSession={onDropSession} />);
    const row = container.querySelector('[data-session-columns]') as HTMLElement;
    fireEvent.dragOver(row, { dataTransfer: dataTransfer('ses-9') });
    expect(screen.getByText('Soltá para abrirla al lado')).toBeTruthy();
    fireEvent.drop(row, { dataTransfer: dataTransfer('ses-9') });
    expect(onDropSession).toHaveBeenCalledWith('ses-9');
    expect(screen.queryByText('Soltá para abrirla al lado')).toBeNull();
  });
});

describe('SessionColumns: la columna en la que se está escribiendo', () => {
  const withInput = (id: string) => ({ id, render: () => <textarea aria-label={`escribir en ${id}`} /> });
  const focused = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('[data-session-column]'))
      .filter((el) => el.hasAttribute('data-focused'))
      .map((el) => el.getAttribute('data-session-column'));

  it('con varias, la que tiene el foco se marca, y sólo ésa', () => {
    const { container } = render(<SessionColumns columns={[withInput('a'), withInput('b')]} />);
    expect(focused(container)).toEqual([]);

    fireEvent.focus(screen.getByLabelText('escribir en b'));
    expect(focused(container)).toEqual(['b']);

    fireEvent.pointerDown(screen.getByLabelText('escribir en a'));
    expect(focused(container)).toEqual(['a']);
  });

  it('el marco va en el color de los ojos del Daimon', () => {
    expect(css).toMatch(/\[data-session-column\]\[data-focused\][^}]*--color-crt-eye-glow/);
  });

  it('las otras columnas quedan atrás, un poco más chicas y tenues, para que la activa se acerque', () => {
    const { container } = render(<SessionColumns columns={[withInput('a'), withInput('b'), withInput('c')]} />);
    const behind = () =>
      Array.from(container.querySelectorAll('[data-session-column][data-behind]')).map((el) =>
        el.getAttribute('data-session-column'),
      );
    expect(behind()).toEqual([]);
    fireEvent.focus(screen.getByLabelText('escribir en b'));
    expect(behind()).toEqual(['a', 'c']);
  });

  it('la activa lleva una luz suave del color de los ojos, y el acercamiento respeta a quien pide menos movimiento', () => {
    expect(css).toMatch(/\[data-session-column\]\[data-focused\]::after\s*\{[^}]*box-shadow:[^}]*--color-crt-eye-glow/);
    expect(css).toMatch(/\[data-session-column\]\[data-behind\]\s*\{[^}]*transform:\s*scale\(0\.9\d+\)/);
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\[data-session-column\]/);
  });

  it('una sola columna no se marca: no hay otra con qué confundirla', () => {
    const { container } = render(<SessionColumns columns={[withInput('a')]} />);
    fireEvent.focus(screen.getByLabelText('escribir en a'));
    expect(focused(container)).toEqual([]);
  });
});
