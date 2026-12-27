// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { WEEK_DAYS, emptyDay, emptyProfile, type PersonProfile } from '../../app/profile';
import { WeekSection } from './WeekSection';

afterEach(cleanup);

function mount(profile: PersonProfile = emptyProfile()) {
  const onChange = vi.fn();
  render(<WeekSection profile={profile} onChange={onChange} />);
  return onChange;
}

describe('WeekSection', () => {
  it('dice para qué sirve el horario: ya no es «por ahora sólo se guarda»', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Tu semana»' }));
    expect(screen.getByText(/no habla ni ofrece ideas por su cuenta/)).toBeTruthy();
    expect(screen.queryByText(/Por ahora sólo se guarda/)).toBeNull();
  });

  it('tu semana: cada día tiene su fila, con trabajo y no molestar', () => {
    mount();

    for (const { label } of WEEK_DAYS) {
      for (const field of ['trabajo desde', 'trabajo hasta', 'no molestar desde', 'no molestar hasta']) {
        expect(screen.getByRole('spinbutton', { name: `${label}: ${field}` })).toBeTruthy();
      }
    }
    expect(screen.getAllByRole('spinbutton')).toHaveLength(28);
  });

  // Lucas, 13/10: "puede querer poner un día una cosa y otro otra".
  it('tu semana: marcar una hora cambia ese día y deja los demás como estaban', () => {
    const profile = emptyProfile();
    profile.week.sat.workFrom = 10;
    const onChange = mount(profile);

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Lunes: trabajo desde' }), { target: { value: '9' } });

    const next = onChange.mock.calls[0]![0] as PersonProfile;
    expect(next.week.mon).toEqual({ ...emptyDay(), workFrom: 9 });
    expect(next.week.sat).toEqual({ ...emptyDay(), workFrom: 10 });
    expect(next.week.tue).toEqual(emptyDay());
    // No se edita el objeto recibido.
    expect(profile.week.mon.workFrom).toBeNull();
  });

  // Review Focus 4.
  it.each([['', null], ['24', null], ['-3', null], ['9.5', null], ['abc', null], ['0', 0], ['23', 23]])(
    'tu semana: «%s» se guarda como %o',
    (typed, saved) => {
      const profile = emptyProfile();
      profile.week.sun.quietTo = 7;
      const onChange = mount(profile);

      fireEvent.change(screen.getByRole('spinbutton', { name: 'Domingo: no molestar hasta' }), { target: { value: typed } });

      expect((onChange.mock.calls[0]![0] as PersonProfile).week.sun.quietTo).toBe(saved);
    },
  );

  it('tu semana muestra lo guardado, y vacío lo que no está marcado', () => {
    const profile = emptyProfile();
    profile.week.mon = { workFrom: 9, workTo: 18, quietFrom: null, quietTo: null };
    mount(profile);

    expect((screen.getByRole('spinbutton', { name: 'Lunes: trabajo desde' }) as HTMLInputElement).value).toBe('9');
    expect((screen.getByRole('spinbutton', { name: 'Lunes: trabajo hasta' }) as HTMLInputElement).value).toBe('18');
    expect((screen.getByRole('spinbutton', { name: 'Lunes: no molestar desde' }) as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('spinbutton', { name: 'Martes: trabajo desde' }) as HTMLInputElement).value).toBe('');
  });

  it('«Repetir el lunes» copia su horario a toda la semana, sin atar los días entre sí', () => {
    const profile = emptyProfile();
    profile.week.mon = { workFrom: 9, workTo: 18, quietFrom: 22, quietTo: 7 };
    profile.week.sat.workFrom = 10;
    const onChange = mount(profile);

    fireEvent.click(screen.getByRole('button', { name: 'Repetir el lunes' }));

    const next = onChange.mock.calls[0]![0] as PersonProfile;
    for (const { id } of WEEK_DAYS) expect(next.week[id]).toEqual(profile.week.mon);
    // Copias, no el mismo objeto: después se puede cambiar un día solo.
    expect(next.week.tue).not.toBe(next.week.mon);
  });
});
