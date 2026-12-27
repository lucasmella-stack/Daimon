// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { getBackendHost, getDaimonApiKey, setBackendHost } from '../../app/remote';
import { RemoteSection } from './RemoteSection';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('Acceso remoto en Conexiones', () => {
  it('el «+» del título abre la cajita y deja el cursor en el host', () => {
    render(<RemoteSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar otro dispositivo' }));
    expect(screen.getByRole('button', { name: /^Otro dispositivo/ }).getAttribute('aria-pressed')).toBe('true');
    expect((document.activeElement as HTMLInputElement).placeholder).toContain('tailnet');
  });

  it('es una cajita cerrada que dice si hay otro host guardado', () => {
    const { unmount } = render(<RemoteSection />);
    expect(screen.getByText('sólo esta compu')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    unmount();

    setBackendHost('http://mipc.tailnet.ts.net');
    render(<RemoteSection />);
    expect(screen.getByText('mipc.tailnet.ts.net')).toBeTruthy();
  });

  it('abierta, guarda la key con el botón o con Enter', () => {
    render(<RemoteSection />);
    fireEvent.click(screen.getByRole('button', { name: /^Otro dispositivo/ }));
    const key = screen.getByPlaceholderText(/Pegá la clave/);
    fireEvent.change(key, { target: { value: 'clave-de-prueba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(getDaimonApiKey()).toBe('clave-de-prueba');

    fireEvent.change(key, { target: { value: 'otra-de-prueba' } });
    fireEvent.keyDown(key, { key: 'Enter' });
    expect(getDaimonApiKey()).toBe('otra-de-prueba');
    expect(getBackendHost()).toBe('');
  });
});
