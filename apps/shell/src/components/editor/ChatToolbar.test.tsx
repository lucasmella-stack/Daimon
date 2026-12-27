// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

import { togglePane, type PaneId } from '../../app/paneStack';
import { ChatToolbar } from './ChatToolbar';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({ title }: { title: string | null }) {
  const [open, setOpen] = useState<PaneId[]>(['summary']);
  return <ChatToolbar title={title} openPanes={open} onToggle={(pane) => setOpen((prev) => togglePane(prev, pane))} />;
}

describe('ChatToolbar', () => {
  it('muestra el nombre de la sesión, y "Nueva sesión" si no tiene', () => {
    render(<Harness title="Arreglar el ruteo" />);
    expect(screen.getByText('Arreglar el ruteo')).toBeTruthy();
    cleanup();
    render(<Harness title={null} />);
    expect(screen.getByText('Nueva sesión')).toBeTruthy();
  });

  it('un toque abre y otro cierra', () => {
    render(<Harness title="x" />);
    const folder = screen.getByRole('button', { name: 'Carpeta' });
    expect(folder.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(folder);
    expect(folder.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(folder);
    expect(folder.getAttribute('aria-pressed')).toBe('false');
  });

  it('los íconos van siempre en el mismo orden', () => {
    render(<Harness title="x" />);
    const labels = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter((l) => l !== 'Opciones de la sesión' && l !== 'Cerrar este chat');
    expect(labels).toEqual(['Resumen', 'Terminal', 'Cambios', 'Navegador', 'Carpeta', 'Git']);
  });
});

describe('ChatToolbar · menú de la sesión', () => {
  it('el ⋮ abre el menú y Cambiar nombre edita el título en la barra', () => {
    const onRename = vi.fn();
    const sessionItem = { id: 's1', title: 'Viejo', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    render(
      <ChatToolbar
        title="Viejo"
        openPanes={[]}
        onToggle={() => {}}
        session={sessionItem}
        actions={{ onRename, onSetFlags: () => {}, onDelete: () => {}, onMove: () => {}, canMoveUp: false, canMoveDown: false }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    fireEvent.click(screen.getByText('Cambiar nombre'));
    const input = screen.getByRole('textbox', { name: 'Nuevo nombre de la sesión' });
    fireEvent.change(input, { target: { value: 'Nuevo' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('Nuevo');
  });

  it('Eliminar del ⋮ cierra el menú y pregunta en la barra; confirmado, borra al vencer la ventana', () => {
    vi.useFakeTimers();
    const onDelete = vi.fn();
    const sessionItem = { id: 's1', title: 'Viejo', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    render(
      <ChatToolbar
        title="Viejo"
        openPanes={[]}
        onToggle={() => {}}
        session={sessionItem}
        actions={{ onRename: () => {}, onSetFlags: () => {}, onDelete, onMove: () => {}, canMoveUp: false, canMoveDown: false }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getAllByText('¿Eliminar?').length).toBeGreaterThan(0);
    expect(screen.getByText('Viejo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    fireEvent.pointerDown(document.body);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(onDelete).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Opciones de la sesión' })).toBeTruthy();
  });

  it('cambiar de sesión mientras pregunta la cancela: no borra la otra', () => {
    vi.useFakeTimers();
    const deleteA = vi.fn();
    const deleteB = vi.fn();
    const a = { id: 'a', title: 'A', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    const b = { ...a, id: 'b', title: 'B' };
    const actions = (onDelete: () => void) => ({ onRename: () => {}, onSetFlags: () => {}, onDelete, onMove: () => {}, canMoveUp: false, canMoveDown: false });
    const { rerender } = render(<ChatToolbar title="A" openPanes={[]} onToggle={() => {}} session={a} actions={actions(deleteA)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    rerender(<ChatToolbar title="B" openPanes={[]} onToggle={() => {}} session={b} actions={actions(deleteB)} />);
    expect(screen.queryByText('¿Eliminar?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Opciones de la sesión' })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(deleteA).not.toHaveBeenCalled();
    expect(deleteB).not.toHaveBeenCalled();
    // El foco, que estaba en Cancelar, vuelve al ⋮ de la sesión nueva.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    // Volver a A no revive la pregunta.
    rerender(<ChatToolbar title="A" openPanes={[]} onToggle={() => {}} session={a} actions={actions(deleteA)} />);
    expect(screen.queryByText('¿Eliminar?')).toBeNull();
  });

  it('al cancelar Eliminar el foco vuelve al ⋮', () => {
    const sessionItem = { id: 's1', title: 'Viejo', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    render(
      <ChatToolbar
        title="Viejo"
        openPanes={[]}
        onToggle={() => {}}
        session={sessionItem}
        actions={{ onRename: () => {}, onSetFlags: () => {}, onDelete: () => {}, onMove: () => {}, canMoveUp: false, canMoveDown: false }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Eliminar/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Opciones de la sesión' }));
  });

  it('el ⋮ ofrece abrir la carpeta afuera cuando la app de escritorio lo da', () => {
    const openCode = vi.fn();
    const sessionItem = { id: 's1', title: 'Viejo', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    render(
      <ChatToolbar
        title="Viejo"
        openPanes={[]}
        onToggle={() => {}}
        session={sessionItem}
        actions={{
          onRename: () => {},
          onSetFlags: () => {},
          onDelete: () => {},
          onMove: () => {},
          canMoveUp: false,
          canMoveDown: false,
          openIn: [{ program: 'code', onSelect: openCode }],
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de la sesión' }));
    fireEvent.click(screen.getByText('Abrir en'));
    fireEvent.click(screen.getByText('VS Code'));
    expect(openCode).toHaveBeenCalledOnce();
  });

  it('sin sesión no hay ⋮', () => {
    render(<ChatToolbar title={null} openPanes={[]} onToggle={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Opciones de la sesión' })).toBeNull();
  });
});

describe('ChatToolbar · vista dividida', () => {
  it('con onClose hay una × que cierra el chat', () => {
    const onClose = vi.fn();
    render(<ChatToolbar title="x" openPanes={[]} onToggle={() => {}} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar este chat' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('sin vista dividida no hay ×', () => {
    render(<ChatToolbar title="x" openPanes={[]} onToggle={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Cerrar este chat' })).toBeNull();
  });
});

describe('ChatToolbar · paneles escondidos', () => {
  it('lo que se esconde no tiene ícono', () => {
    render(<ChatToolbar title="x" openPanes={[]} onToggle={() => {}} hiddenPanes={['browser']} />);
    expect(screen.queryByRole('button', { name: 'Navegador' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Terminal' })).toBeTruthy();
  });
});

describe('ChatToolbar · los íconos pueden ir en otro lado', () => {
  it('sin los íconos de paneles, queda el título', () => {
    render(<ChatToolbar title="Mi sesión" openPanes={[]} onToggle={() => {}} paneToggles={false} />);
    expect(screen.getByText('Mi sesión')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resumen' })).toBeNull();
  });
});

describe('ChatToolbar · el ⋮ al lado de la × de los paneles', () => {
  it('con un lugar afuera, el ⋮ se dibuja ahí y renombrar sigue en la barra', () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    const session = { id: 'a', title: 'A', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };
    const actions = { onRename: vi.fn(), onSetFlags: () => {}, onDelete: () => {}, onMove: () => {}, canMoveUp: false, canMoveDown: false };
    const { container } = render(
      <ChatToolbar title="A" openPanes={['summary']} onToggle={() => {}} paneToggles={false} session={session} actions={actions} menuSlot={slot} />,
    );
    const dots = screen.getByRole('button', { name: 'Opciones de la sesión' });
    expect(slot.contains(dots)).toBe(true);
    expect(container.contains(dots)).toBe(false);
    fireEvent.click(dots);
    fireEvent.click(screen.getByRole('menuitem', { name: /Cambiar nombre/ }));
    expect(container.querySelector('input[aria-label="Nuevo nombre de la sesión"]')).toBeTruthy();
    slot.remove();
  });
});

describe('ChatToolbar · la ⌄ del nombre', () => {
  it('lista las otras sesiones recientes y elige una', () => {
    const base = { workspace: '', surface: 'editor', createdAt: 0 };
    const sessions = [
      { ...base, id: 'a', title: 'Actual', updatedAt: 3 },
      { ...base, id: 'b', title: 'Vieja', updatedAt: 1 },
      { ...base, id: 'c', title: 'Reciente', updatedAt: 2 },
      { ...base, id: 'd', title: 'Archivada', updatedAt: 4, archived: true },
    ];
    const onPick = vi.fn();
    render(
      <ChatToolbar title="Actual" openPanes={[]} onToggle={() => {}} session={sessions[0]} switcher={{ sessions, onPick }} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Actual/ }));
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual(['Reciente', 'Vieja']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reciente' }));
    expect(onPick).toHaveBeenCalledWith('c');
  });

  it('un pedido largo entra en un renglón', () => {
    const base = { workspace: '', surface: 'editor', createdAt: 0 };
    const largo = 'Agregá un comentario de una línea arriba de _to_title en wcp/mapper/transforms.py';
    render(
      <ChatToolbar
        title="Actual"
        openPanes={[]}
        onToggle={() => {}}
        session={{ ...base, id: 'a', title: 'Actual', updatedAt: 2 }}
        switcher={{ sessions: [{ ...base, id: 'a', title: 'Actual', updatedAt: 2 }, { ...base, id: 'b', title: largo, updatedAt: 1 }], onPick: () => {} }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Actual/ }));
    const label = screen.getByRole('menuitem').textContent ?? '';
    expect(label.length).toBeLessThanOrEqual(40);
    expect(label.endsWith('…')).toBe(true);
  });
});
