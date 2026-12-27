// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { MAX_PROFILE_ENTRY_CHARS, PROFILE_FIELDS, emptyProfile, type PersonProfile } from '../../app/profile';
import { ProfileSection } from './ProfileSection';

afterEach(cleanup);

function mount(profile: PersonProfile = emptyProfile()) {
  const onChange = vi.fn();
  render(<ProfileSection profile={profile} onChange={onChange} />);
  return onChange;
}

describe('ProfileSection', () => {
  it('los casilleros están marcados como privados: el Observador y la ayuda no los leen', () => {
    mount();
    for (const { label } of PROFILE_FIELDS) {
      expect(screen.getByRole('textbox', { name: label }).closest('[data-private]')).not.toBeNull();
    }
  });

  it('muestra los cuatro casilleros con lo guardado, cada uno con su candado abierto', () => {
    const profile = emptyProfile();
    profile.entries.work.text = 'Sonidista';
    mount(profile);

    for (const { label } of PROFILE_FIELDS) {
      expect(screen.getByRole('textbox', { name: label })).toBeTruthy();
      expect(screen.getByRole('switch', { name: `${label}: sólo el modelo local` }).getAttribute('aria-checked')).toBe('false');
    }
    expect((screen.getByRole('textbox', { name: 'A qué te dedicás' }) as HTMLTextAreaElement).value).toBe('Sonidista');
  });

  it('escribir en un casillero cambia ése y deja los demás como estaban', () => {
    const profile = emptyProfile();
    profile.entries.help = { text: 'Ordenar mi semana', locked: true };
    const onChange = mount(profile);

    fireEvent.change(screen.getByRole('textbox', { name: 'En qué querés crecer' }), { target: { value: 'Inglés' } });

    const next = onChange.mock.calls[0]![0] as PersonProfile;
    expect(next.entries.grow).toEqual({ text: 'Inglés', locked: false });
    expect(next.entries.help).toEqual({ text: 'Ordenar mi semana', locked: true });
    // No se edita el objeto recibido.
    expect(profile.entries.grow.text).toBe('');
  });

  it('poner el candado no toca el texto', () => {
    const profile = emptyProfile();
    profile.entries.work = { text: 'Sonidista', locked: false };
    const onChange = mount(profile);

    fireEvent.click(screen.getByRole('switch', { name: 'A qué te dedicás: sólo el modelo local' }));

    expect((onChange.mock.calls[0]![0] as PersonProfile).entries.work).toEqual({ text: 'Sonidista', locked: true });
  });

  it('un casillero con candado lo muestra cerrado', () => {
    const profile = emptyProfile();
    profile.entries.explain.locked = true;
    mount(profile);

    expect(
      screen.getByRole('switch', { name: 'Cómo querés que te explique: sólo el modelo local' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('sacar un candado lo deja abierto, sin tocar el texto', () => {
    const profile = emptyProfile();
    profile.entries.help = { text: 'Ordenar mi semana', locked: true };
    const onChange = mount(profile);

    fireEvent.click(screen.getByRole('switch', { name: 'En qué querés que te ayude: sólo el modelo local' }));

    expect((onChange.mock.calls[0]![0] as PersonProfile).entries.help).toEqual({ text: 'Ordenar mi semana', locked: false });
  });

  it('cada candado dice a la vista adónde puede ir su dato', () => {
    const profile = emptyProfile();
    profile.entries.work.locked = true;
    mount(profile);

    const lock = (name: string) => screen.getByRole('switch', { name: `${name}: sólo el modelo local` });
    expect(lock('A qué te dedicás').textContent).toBe('sólo local');
    expect(lock('En qué querés que te ayude').textContent).toBe('puede ir a la nube');
  });

  it('los casilleros no dejan escribir más que el tope', () => {
    mount();
    expect(screen.getByRole('textbox', { name: 'A qué te dedicás' }).getAttribute('maxlength')).toBe(String(MAX_PROFILE_ENTRY_CHARS));
  });

  it('dice qué hace el candado, y la semana ya no está acá: vive con lo proactivo', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Lo que Daimon sabe de vos»' }));
    expect(screen.getByText(/Con candado, sólo lo usa el modelo local/)).toBeTruthy();
    expect(screen.queryByText('Tu semana')).toBeNull();
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
  });
});
