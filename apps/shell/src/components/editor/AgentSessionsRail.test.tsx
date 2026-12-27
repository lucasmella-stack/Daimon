// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AgentSessionSummary } from '@daimon/core';

import { AgentSessionsRail } from './AgentSessionsRail';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function session(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'ses-1',
    title: 'Corregir parser',
    workspace: 'repos/daimon',
    surface: 'editor',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const first = session({ id: 'ses-1', title: 'Primera', updatedAt: 3000 });
const second = session({ id: 'ses-2', title: 'Segunda', updatedAt: 2000 });
const third = session({ id: 'ses-3', title: 'Tercera', updatedAt: 1000 });

function renderRail(overrides: Partial<React.ComponentProps<typeof AgentSessionsRail>> = {}) {
  const props = {
    sessions: [first, second, third],
    activeId: 'ses-1',
    busy: false,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onRename: vi.fn(),
    onSetFlags: vi.fn(),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const view = render(<AgentSessionsRail {...props} />);
  return { ...view, props };
}

function rowTitles(): string[] {
  return screen.getAllByTestId('agent-session-title').map((el) => el.textContent);
}

function openMenu(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `Opciones de ${title}` }));
}

/** La fila (el div `group relative`) que contiene el título de una sesión. */
function rowFor(title: string): HTMLElement {
  const label = screen.getByText(title, { selector: '[data-testid="agent-session-title"]' });
  // La fila entera: la pregunta de Eliminar va en su renglón, debajo de la fila clickeable.
  return label.closest('[data-session-row]') as HTMLElement;
}

describe('AgentSessionsRail · menú de acciones', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('el botón ⋮ abre un menú con Cambiar nombre, Fijar y Archivar', () => {
    renderRail();
    expect(screen.queryByText('Cambiar nombre')).toBeNull();
    openMenu('Segunda');
    expect(screen.getByText('Cambiar nombre')).toBeTruthy();
    expect(screen.getByText('Fijar')).toBeTruthy();
    expect(screen.getByText('Archivar')).toBeTruthy();
  });

  it('Cambiar nombre muestra un input inline; Enter confirma con el título recortado', () => {
    const { props } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByText('Cambiar nombre'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('Segunda');
    fireEvent.change(input, { target: { value: '  Segunda renombrada ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onRename).toHaveBeenCalledWith('ses-2', 'Segunda renombrada');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('Escape cancela el renombrado sin llamar al callback', () => {
    const { props } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByText('Cambiar nombre'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'otro' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(props.onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Segunda')).toBeTruthy();
  });

  it('Fijar llama a onSetFlags y las fijadas se listan primero', () => {
    const { props, rerender } = renderRail();
    expect(rowTitles()).toEqual(['Primera', 'Segunda', 'Tercera']);
    openMenu('Tercera');
    fireEvent.click(screen.getByText('Fijar'));
    expect(props.onSetFlags).toHaveBeenCalledWith('ses-3', { pinned: true });

    rerender(
      <AgentSessionsRail
        {...props}
        sessions={[first, second, { ...third, pinned: true }]}
      />,
    );
    expect(rowTitles()).toEqual(['Tercera', 'Primera', 'Segunda']);
    openMenu('Tercera');
    expect(screen.getByText('Desfijar')).toBeTruthy();
  });

  it('Archivar llama a onSetFlags; las archivadas sólo aparecen al desplegar "Archivadas (n)"', () => {
    const { props, rerender } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByText('Archivar'));
    expect(props.onSetFlags).toHaveBeenCalledWith('ses-2', { archived: true });

    rerender(
      <AgentSessionsRail
        {...props}
        sessions={[first, { ...second, archived: true }, third]}
      />,
    );
    expect(rowTitles()).toEqual(['Primera', 'Tercera']);
    const toggle = screen.getByRole('button', { name: 'Archivadas (1)' });
    fireEvent.click(toggle);
    expect(rowTitles()).toEqual(['Primera', 'Tercera', 'Segunda']);
    openMenu('Segunda');
    expect(screen.getByText('Desarchivar')).toBeTruthy();
    fireEvent.click(screen.getByText('Desarchivar'));
    expect(props.onSetFlags).toHaveBeenCalledWith('ses-2', { archived: false });
  });

  it('sin archivadas no muestra el enlace "Archivadas"', () => {
    renderRail();
    expect(screen.queryByRole('button', { name: /Archivadas/ })).toBeNull();
  });

  it('la fila no trae un Eliminar suelto: borrar vive en el menú ⋮', () => {
    renderRail();
    expect(within(rowFor('Segunda')).queryByRole('button', { name: 'Eliminar' })).toBeNull();
  });

  /**
   * Eliminar es una fila más del menú (se llega con las flechas). Al elegirla el
   * menú se cierra y la pregunta aparece en la fila: la ventana de deshacer vive
   * ahí, no en el menú, así cerrarlo no cancela un borrado ya confirmado.
   */
  it('Eliminar del menú ⋮ cierra el menú y pregunta en la fila; Cancelar no borra', () => {
    const { props } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      within(rowFor('Segunda')).getAllByText('¿Eliminar?').length,
    ).toBeGreaterThan(0);
    fireEvent.click(within(rowFor('Segunda')).getByRole('button', { name: 'Cancelar' }));
    expect(props.onDelete).not.toHaveBeenCalled();
    // Vuelve al reposo: la fila no queda con un Eliminar suelto.
    expect(within(rowFor('Segunda')).queryByRole('button', { name: 'Eliminar' })).toBeNull();
  });

  it('mientras pregunta, el ⋯ de la fila no se ve ni se enfoca; al cancelar el foco vuelve a él', () => {
    renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    const trigger = screen.getByRole('button', { name: 'Opciones de Segunda' });
    expect(trigger.className).toMatch(/\binvisible\b/);
    fireEvent.click(within(rowFor('Segunda')).getByRole('button', { name: 'Cancelar' }));
    expect(trigger.className).not.toMatch(/\binvisible\b/);
    expect(document.activeElement).toBe(trigger);
  });

  it('si la fila se va mientras pregunta (archivada), al volver no sigue preguntando', () => {
    const { props, rerender } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    rerender(<AgentSessionsRail {...props} sessions={[first, { ...second, archived: true }, third]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archivadas (1)' }));
    expect(within(rowFor('Segunda')).queryByText('¿Eliminar?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Opciones de Segunda' }).className).not.toMatch(/\binvisible\b/);
  });

  it('al vencer la ventana no le roba el foco a otro menú abierto', async () => {
    vi.useFakeTimers();
    renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    fireEvent.click(within(rowFor('Segunda')).getByRole('button', { name: 'Eliminar' }));
    openMenu('Tercera');
    const menu = screen.getByRole('menu');
    menu.focus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(document.activeElement).toBe(menu);
  });

  it('confirmar una y elegir Eliminar en otra no pierde el primer borrado', async () => {
    vi.useFakeTimers();
    const { props } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    fireEvent.click(within(rowFor('Segunda')).getByRole('button', { name: 'Eliminar' }));
    openMenu('Tercera');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(props.onDelete).toHaveBeenCalledWith('ses-2');
    expect(props.onDelete).not.toHaveBeenCalledWith('ses-3');
  });

  it('confirmado, un clic en otro lado durante la ventana de deshacer no cancela el borrado', async () => {
    vi.useFakeTimers();
    const { props } = renderRail();
    openMenu('Segunda');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    fireEvent.click(within(rowFor('Segunda')).getByRole('button', { name: 'Eliminar' }));
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(props.onDelete).toHaveBeenCalledWith('ses-2');
  });

  it('si el host rechaza el borrado (409) muestra el mensaje en rojo debajo de la fila', async () => {
    vi.useFakeTimers();
    const onDelete = vi
      .fn()
      .mockRejectedValue(new Error('la sesión tiene una ejecución activa; cancelala primero'));
    renderRail({ onDelete });

    openMenu('Primera');
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    fireEvent.click(within(rowFor('Primera')).getByRole('button', { name: 'Eliminar' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    const error = screen.getByText('la sesión tiene una ejecución activa; cancelala primero');
    expect(error.className).toContain('text-rose');
  });

  it('con sólo onDelete el ⋮ igual aparece, para poder borrar', () => {
    renderRail({ onRename: undefined, onSetFlags: undefined });
    openMenu('Segunda');
    expect(screen.getByRole('menuitem', { name: /Eliminar/ })).toBeTruthy();
  });

  it('sin callbacks de acciones no renderiza el botón ⋮', () => {
    renderRail({ onRename: undefined, onSetFlags: undefined, onDelete: undefined });
    expect(screen.queryByRole('button', { name: /Opciones de/ })).toBeNull();
  });
});

/**
 * La lista de sesiones scrollea (`overflow-y-auto`); un menú `absolute` dentro
 * de ella se recortaba al borde de la lista (se veía "Cambiar nombre, Fijar, Archi…").
 * Ahora el `Popover` lo monta en un portal fijo a la ventana, anclado al botón ⋮.
 */
describe("AgentSessionsRail: el menú no se recorta dentro de la lista", () => {
  it("el menú se posiciona fijo respecto de la ventana, anclado al botón ⋮", () => {
    const sessions = [session({ id: "s1", title: "prueba" })];
    render(<AgentSessionsRail sessions={sessions} activeId={null} busy={false} onSelect={() => {}} onNew={() => {}} onRename={() => {}} />);
    const trigger = screen.getByRole("button", { name: "Opciones de prueba" });
    trigger.getBoundingClientRect = () => ({ top: 300, bottom: 320, left: 40, right: 260, width: 220, height: 20, x: 40, y: 300, toJSON: () => ({}) }) as DOMRect;
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    const panel = menu.closest("[data-popover]") as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.className).toMatch(/\bfixed\b/);
    // Debajo del botón (bottom 320 + POPOVER_GAP 6), no pegado al contenedor.
    expect(panel.style.top).toBe("326px");
    expect(panel.className).not.toMatch(/\babsolute\b/);
  });
});

describe('AgentSessionsRail · no leídas y orden manual', () => {
  afterEach(cleanup);

  it('una sesión no leída lleva su puntito', () => {
    renderRail({ sessions: [{ ...second, unread: true }, first] });
    expect(within(rowFor(second.title)).getByLabelText('No leída')).toBeTruthy();
    expect(within(rowFor(first.title)).queryByLabelText('No leída')).toBeNull();
  });

  it('Mover hacia arriba manda el nuevo orden', () => {
    const onSetFlags = vi.fn();
    renderRail({ onSetFlags });
    const titles = rowTitles();
    openMenu(titles[1]!);
    fireEvent.click(screen.getByText('Mover hacia arriba'));
    const orders = onSetFlags.mock.calls.map(([id, flags]) => [id, (flags as { order?: number }).order]);
    const moved = orders.find(([, order]) => order === 0);
    expect(moved?.[0]).toBe([first, second, third].find((s) => s.title === titles[1])!.id);
  });
});

describe('AgentSessionsRail · vista dividida', () => {
  afterEach(cleanup);

  it('otra sesión se puede abrir en vista dividida; la activa no', () => {
    const onOpenSplit = vi.fn();
    renderRail({ onOpenSplit, activeId: 'ses-1' });
    openMenu('Segunda');
    fireEvent.click(screen.getByText('Abrir en'));
    fireEvent.click(screen.getByText('Abrir al lado'));
    expect(onOpenSplit).toHaveBeenCalledWith('ses-2');

    openMenu('Primera');
    expect(screen.queryByText('Abrir en')).toBeNull();
  });
});

describe('AgentSessionsRail · abrir afuera', () => {
  afterEach(cleanup);

  it('Nueva ventana y Abrir en… salen de lo que da la app de escritorio para esa sesión', () => {
    const openWindow = vi.fn();
    const openCode = vi.fn();
    const openers = vi.fn(() => ({ openWindow, openIn: [{ program: 'code' as const, onSelect: openCode }] }));
    renderRail({ openers });
    openMenu('Segunda');
    expect(openers).toHaveBeenCalledWith(expect.objectContaining({ id: 'ses-2' }));
    fireEvent.click(screen.getByText('Abrir en'));
    fireEvent.click(screen.getByText('Nueva ventana'));
    expect(openWindow).toHaveBeenCalledOnce();
    openMenu('Segunda');
    fireEvent.click(screen.getByText('Abrir en'));
    fireEvent.click(screen.getByText('VS Code'));
    expect(openCode).toHaveBeenCalledOnce();
  });
});

describe('AgentSessionsRail · el ícono de adelante dice en qué anda', () => {
  afterEach(cleanup);

  it('esperando aprobación gana a no leída, y va después del título (al lado del …)', () => {
    renderRail({
      sessions: [{ ...second, unread: true }, first, third],
      states: { 'ses-2': 'approval', 'ses-3': 'failed' },
    });
    const row = rowFor(second.title);
    const icon = within(row).getByLabelText('Espera tu aprobación');
    expect(within(row).queryByLabelText('No leída')).toBeNull();
    const title = within(row).getByTestId('agent-session-title');
    expect(icon.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(within(rowFor(third.title)).getByLabelText('Falló')).toBeTruthy();
  });

  it('una corrida en marcha de otra sesión también la muestra trabajando', () => {
    renderRail({ states: { 'ses-3': 'working' } });
    expect(within(rowFor(third.title)).getByLabelText('Trabajando')).toBeTruthy();
    expect(within(rowFor(first.title)).queryByLabelText('Trabajando')).toBeNull();
  });

  it('mientras trabaja sólo se ve el cubito: la etapa ya se lee en la sesión y se comía el nombre', () => {
    renderRail({ states: { 'ses-3': 'working' } });
    // «Trabajando» es el nombre del ícono para el lector de pantalla: no se ve escrito.
    expect(rowFor(third.title).textContent).toBe(`${third.title}Trabajando`);
    expect(within(rowFor(third.title)).getByText('Trabajando').tagName.toLowerCase()).toBe('title');
  });
});

describe('AgentSessionsRail · la PR de la sesión', () => {
  afterEach(cleanup);

  it('muestra la PR adelante, pero aprobación y falló le ganan', () => {
    renderRail({
      sessions: [
        { ...first, pr: { number: 398, state: 'open', url: 'u' } },
        { ...second, pr: { number: 12, state: 'merged', url: 'u' } },
        { ...third, pr: { number: 5, state: 'draft', url: 'u' } },
      ],
      states: { 'ses-3': 'approval' },
    });
    expect(within(rowFor(first.title)).getByLabelText('PR #398 abierta').textContent).toBe('398');
    expect(within(rowFor(second.title)).getByLabelText('PR #12 mergeada')).toBeTruthy();
    expect(within(rowFor(third.title)).getByLabelText('Espera tu aprobación')).toBeTruthy();
    expect(within(rowFor(third.title)).queryByLabelText(/PR #5/)).toBeNull();
  });
});
