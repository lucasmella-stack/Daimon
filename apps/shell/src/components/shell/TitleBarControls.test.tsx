// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShellView } from '../ShellSidebar';
import { TitleBarControls } from './TitleBarControls';

afterEach(cleanup);

function Harness({ onNewChat = vi.fn(), onToggleSidebar = vi.fn(), onNewSession = vi.fn() }) {
  const [view, setView] = useState<ShellView>('chat');
  return (
    <>
      <span data-testid="vista">{view}</span>
      <TitleBarControls
        activeView={view}
        sidebarCollapsed
        onToggleSidebar={onToggleSidebar}
        onSelectView={setView}
        onNewChat={onNewChat}
        onNewSession={onNewSession}
        editorTheme="dark"
        onToggleTheme={vi.fn()}
      />
      <button type="button" onClick={() => setView('editor')}>ir al editor</button>
    </>
  );
}

describe('la barra de la ventana, como la de Claude', () => {
  it('el botón del costado lo pliega y lo muestra', () => {
    const onToggleSidebar = vi.fn();
    render(<Harness onToggleSidebar={onToggleSidebar} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar el costado' }));
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });

  it('atrás y adelante recorren las vistas visitadas', () => {
    render(<Harness />);
    const back = screen.getByRole('button', { name: 'Atrás' }) as HTMLButtonElement;
    const forward = screen.getByRole('button', { name: 'Adelante' }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    fireEvent.click(screen.getByText('ir al editor'));
    expect(screen.getByTestId('vista').textContent).toBe('editor');
    fireEvent.click(back);
    expect(screen.getByTestId('vista').textContent).toBe('chat');
    expect(forward.disabled).toBe(false);
    fireEvent.click(forward);
    expect(screen.getByTestId('vista').textContent).toBe('editor');
  });

  it('el ☰ es como el de Claude: Archivo, Edición, Ver, Ir y Ayuda', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    const top = screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());
    expect(top).toEqual(['Archivo', 'Edición', 'Ver', 'Ir', 'Ayuda']);
  });

  it('Ir lleva a las secciones y a Ajustes', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByText('Ir'));
    fireEvent.click(screen.getByText('Editor'));
    expect(screen.getByTestId('vista').textContent).toBe('editor');
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByText('Ir'));
    fireEvent.click(screen.getAllByText('Ajustes').at(-1)!);
    expect(screen.getByTestId('vista').textContent).toBe('settings');
  });

  it('Archivo → Nueva sesión de Código abre una sesión y va al editor; Nuevo chat, un chat', () => {
    const onNewSession = vi.fn();
    const onNewChat = vi.fn();
    render(<Harness onNewSession={onNewSession} onNewChat={onNewChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByText('Archivo'));
    fireEvent.click(screen.getByText('Nueva sesión de Código'));
    expect(onNewSession).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('vista').textContent).toBe('editor');
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByText('Archivo'));
    fireEvent.click(screen.getByText('Nuevo chat'));
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });

  it('Alt+← vuelve atrás, como dice el menú', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('ir al editor'));
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(screen.getByTestId('vista').textContent).toBe('chat');
  });
});
