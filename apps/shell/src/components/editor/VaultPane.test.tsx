// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { VaultPane } from './VaultPane';

afterEach(cleanup);

const vaultWith = (names: string[] | null, over: object = {}) => ({
  workspace: 'tienda',
  names,
  error: null,
  save: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  ...over,
});
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('VaultPane', () => {
  it('guarda una clave nueva y no deja el valor escrito', async () => {
    const vault = vaultWith([]);
    render(<VaultPane vault={vault} asked={[]} onAnswered={() => {}} />);
    type('Nombre de la clave', ' STRIPE_KEY ');
    type('Valor de la clave', 'secreto');
    expect((screen.getByLabelText('Valor de la clave') as HTMLInputElement).type).toBe('password');
    press('Guardar');
    await waitFor(() => expect(vault.save).toHaveBeenCalledWith('STRIPE_KEY', 'secreto'));
    await screen.findByRole('status');
    expect((screen.getByLabelText('Valor de la clave') as HTMLInputElement).value).toBe('');
  });

  it('la que pide el agente viene con el nombre puesto, y al guardarla lo avisa', async () => {
    const vault = vaultWith(['OTRA']);
    const onAnswered = vi.fn();
    render(<VaultPane vault={vault} asked={['DATABASE_URL']} onAnswered={onAnswered} />);
    expect(screen.queryByLabelText('Nombre de la clave')).toBeNull();
    type('Valor de DATABASE_URL', 'x');
    press('Guardar');
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith('DATABASE_URL'));
    expect(vault.save).toHaveBeenCalledWith('DATABASE_URL', 'x');
  });

  it('si el agente pide otra mientras se escribe una, lo escrito no pasa a la otra', () => {
    const vault = vaultWith([]);
    const { rerender } = render(<VaultPane vault={vault} asked={[]} onAnswered={() => {}} />);
    type('Nombre de la clave', 'MIA');
    type('Valor de la clave', 'valor de la mía');
    rerender(<VaultPane vault={vault} asked={['PEDIDA']} onAnswered={() => {}} />);
    expect((screen.getByLabelText('Valor de PEDIDA') as HTMLInputElement).value).toBe('');
    fireEvent.submit(screen.getByLabelText('Valor de PEDIDA').closest('form')!);
    expect(vault.save).not.toHaveBeenCalled();
  });

  it('cambiar una pide el valor nuevo; eliminar pregunta antes', async () => {
    const vault = vaultWith(['A', 'B']);
    render(<VaultPane vault={vault} asked={[]} onAnswered={() => {}} />);
    press('Cambiar B');
    type('Valor de B', 'nuevo');
    press('Guardar');
    await waitFor(() => expect(vault.save).toHaveBeenCalledWith('B', 'nuevo'));
    press('Eliminar A');
    expect(vault.remove).not.toHaveBeenCalled();
    press('No');
    press('Eliminar A');
    press('Eliminar');
    await waitFor(() => expect(vault.remove).toHaveBeenCalledWith('A'));
  });

  it('si no se pudo guardar dice por qué y no pierde lo escrito', async () => {
    const vault = vaultWith([], { save: vi.fn(async () => Promise.reject(new Error('PATH es una variable del sistema'))) });
    render(<VaultPane vault={vault} asked={[]} onAnswered={() => {}} />);
    type('Nombre de la clave', 'PATH');
    type('Valor de la clave', 'x');
    press('Guardar');
    expect((await screen.findByRole('alert')).textContent).toContain('variable del sistema');
    expect((screen.getByLabelText('Valor de la clave') as HTMLInputElement).value).toBe('x');
  });
});
