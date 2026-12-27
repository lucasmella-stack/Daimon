// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { RUN_MODE_STORAGE_KEY } from '../../app/runMode';
import { RunModeSelect } from './RunModeSelect';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('RunModeSelect', () => {
  it('muestra los modos con su descripción y marca el elegido', () => {
    render(<RunModeSelect />);
    fireEvent.click(screen.getByRole('button', { name: 'Modo: Auto' }));
    const auto = screen.getByRole('menuitemradio', { name: /Auto/ });
    expect(auto.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: /Manual/ }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Armar un plan antes de tocar nada')).toBeTruthy();
  });

  it('elegir Plan lo muestra en el chip y lo recuerda', () => {
    const { unmount } = render(<RunModeSelect />);
    fireEvent.click(screen.getByRole('button', { name: 'Modo: Auto' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Plan/ }));
    expect(screen.getByRole('button', { name: 'Modo: Plan' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(RUN_MODE_STORAGE_KEY)!)).toBe('plan');
    unmount();
    render(<RunModeSelect />);
    expect(screen.getByRole('button', { name: 'Modo: Plan' })).toBeTruthy();
  });

  it('con el menú abierto, el número elige el modo', () => {
    render(<RunModeSelect />);
    fireEvent.click(screen.getByRole('button', { name: 'Modo: Auto' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: '2' });
    expect(screen.getByRole('button', { name: 'Modo: Manual' })).toBeTruthy();
  });

  it('Consulta es un modo más: se elige, se recuerda como ask y tiene su número', () => {
    const { unmount } = render(<RunModeSelect />);
    fireEvent.click(screen.getByRole('button', { name: 'Modo: Auto' }));
    expect(screen.getByText('Leer el repo y responder, sin tocar nada')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu'), { key: '4' });
    expect(screen.getByRole('button', { name: 'Modo: Consulta' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(RUN_MODE_STORAGE_KEY)!)).toBe('ask');
    unmount();
    render(<RunModeSelect />);
    expect(screen.getByRole('button', { name: 'Modo: Consulta' })).toBeTruthy();
  });

  it('un valor guardado que no es un modo cae en Auto', () => {
    localStorage.setItem(RUN_MODE_STORAGE_KEY, JSON.stringify('turbo'));
    render(<RunModeSelect />);
    expect(screen.getByRole('button', { name: 'Modo: Auto' })).toBeTruthy();
  });
});
