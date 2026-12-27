// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import type { AuthSession } from '../../app/auth';
import { AccountSection } from './AccountSection';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const server: AuthSession = {
  token: 't',
  issuedAt: 0,
  mode: 'server',
  user: { id: 'account:1', email: 'lucas@example.com', username: 'lucas', name: 'Lucas' },
};

function setup(session: AuthSession | null = server) {
  const api = { session, updateProfile: vi.fn(async () => {}), changePassword: vi.fn(async () => {}) };
  render(<AccountSection account={api} />);
  return api;
}

describe('AccountSection', () => {
  it('guarda sólo lo que cambió', async () => {
    const api = setup();
    const save = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Tu nombre'), { target: { value: 'Lucas Mella' } });
    fireEvent.click(save);

    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ name: 'Lucas Mella' }));
    expect(await screen.findByText('Guardado.')).toBeTruthy();
  });

  it('cambiar el email pide la contraseña actual y la manda', async () => {
    const api = setup();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'nuevo@example.com' } });
    const save = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Contraseña actual para el email'), { target: { value: 'clave-actual' } });
    fireEvent.click(save);

    await waitFor(() =>
      expect(api.updateProfile).toHaveBeenCalledWith({ email: 'nuevo@example.com', currentPassword: 'clave-actual' }),
    );
  });

  it('el error del host se muestra, no se traga', async () => {
    const api = setup();
    api.updateProfile.mockRejectedValueOnce(new Error('Ese nombre de usuario ya está en uso.'));
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'otra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Ese nombre de usuario ya está en uso.');
  });

  it('la contraseña nueva tiene que tener 8 caracteres y coincidir', async () => {
    const api = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }));
    fireEvent.change(screen.getByLabelText('Contraseña actual'), { target: { value: 'vieja-clave' } });
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: 'corta' } });
    expect(screen.getByRole('alert').textContent).toContain('8 caracteres');

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: 'nueva-clave-larga' } });
    fireEvent.change(screen.getByLabelText('Repetir nueva contraseña'), { target: { value: 'otra-cosa-larga' } });
    expect(screen.getByRole('alert').textContent).toContain('no coinciden');

    fireEvent.change(screen.getByLabelText('Repetir nueva contraseña'), { target: { value: 'nueva-clave-larga' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
    await waitFor(() => expect(api.changePassword).toHaveBeenCalledWith('vieja-clave', 'nueva-clave-larga'));
    expect(await screen.findByText(/Se cerraron tus otras sesiones/)).toBeTruthy();
  });

  it('una sesión local no tiene cuenta que editar y lo dice', () => {
    setup({ ...server, mode: 'local' });

    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Qué es «/ }));
    expect(screen.getByText(/Sesión local de esta máquina/)).toBeTruthy();
  });

  it('el "Guardado." se ve aunque el host devuelva el usuario nuevo y el formulario se rearme', async () => {
    function WithHost() {
      const [session, setSession] = useState<AuthSession>(server);
      const api = {
        session,
        updateProfile: async (patch: { name?: string }) => {
          setSession({ ...session, user: { ...session.user, name: patch.name ?? session.user.name } });
        },
        changePassword: async () => {},
      };
      return <AccountSection account={api} />;
    }
    render(<WithHost />);
    fireEvent.change(screen.getByLabelText('Tu nombre'), { target: { value: 'Lucas Mella' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Guardado.')).toBeTruthy();
    expect((screen.getByLabelText('Tu nombre') as HTMLInputElement).value).toBe('Lucas Mella');
  });

  it('el mismo usuario en otras mayúsculas no es un cambio', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'LUCAS' } });

    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
