// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SHELL_COLOR_IDS, SHELL_COLORS } from '../avatar/shells';
import { CharacterSection, InterfaceColorSection } from './VisualRigSection';

afterEach(cleanup);

const character = {
  eyeStyle: 'daimon' as const,
  onEyeStyleChange: vi.fn(),
  shellColor: 'crema' as const,
  onShellColorChange: vi.fn(),
};

describe('CharacterSection', () => {
  it('muestra el monitor en vivo arriba del personaje', () => {
    const { container } = render(<CharacterSection {...character} eyeStyle="ada" />);
    expect(container.querySelector('[data-eye-style]')?.getAttribute('data-eye-style')).toBe('ada');
  });

  it('los ojos no se tiñen a mano, y el color de la interfaz no es parte del personaje', () => {
    render(<CharacterSection {...character} />);
    expect(screen.queryByText('Ojos de daimon')).toBeNull();
    expect(screen.queryByText('Color de la interfaz')).toBeNull();
  });

  it('ofrece los tres personajes, marca el elegido y avisa el cambio', () => {
    const onEyeStyleChange = vi.fn();
    render(<CharacterSection {...character} onEyeStyleChange={onEyeStyleChange} />);
    const options = within(screen.getByRole('radiogroup', { name: 'Personaje' })).getAllByRole('radio');
    expect(options.map((o) => o.textContent)).toEqual(['Daimon', 'Marvin', 'Ada']);
    expect(screen.getByRole('radio', { name: 'Daimon' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Ada' }));
    expect(onEyeStyleChange).toHaveBeenCalledWith('ada');
  });

  it('ofrece todos los colores de carcasa, marca el elegido y avisa el cambio', () => {
    const onShellColorChange = vi.fn();
    render(<CharacterSection {...character} shellColor="grafito" onShellColorChange={onShellColorChange} />);
    const group = within(screen.getByRole('radiogroup', { name: 'Carcasa' }));
    expect(group.getAllByRole('radio').map((o) => o.getAttribute('aria-label'))).toEqual(
      SHELL_COLOR_IDS.map((id) => SHELL_COLORS[id].label),
    );
    expect(group.getByRole('radio', { name: 'Grafito' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(group.getByRole('radio', { name: 'Rosa' }));
    expect(onShellColorChange).toHaveBeenCalledWith('rosa');
  });

  it('el monitor de arriba lleva la carcasa elegida', () => {
    const { container } = render(<CharacterSection {...character} shellColor="azul" />);
    expect(container.querySelector('[data-shell-color]')?.getAttribute('data-shell-color')).toBe('azul');
  });
});

describe('InterfaceColorSection', () => {
  it('deja elegir el color de la interfaz, y nada del personaje', () => {
    const onUiHueChange = vi.fn();
    render(<InterfaceColorSection uiHue={48} onUiHueChange={onUiHueChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Color de la interfaz: Blanco y negro' }));
    expect(onUiHueChange).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('radiogroup', { name: 'Personaje' })).toBeNull();
  });

  it('con Auro el color de la interfaz es el de la marca y no se elige', () => {
    render(<InterfaceColorSection uiHue={null} onUiHueChange={vi.fn()} brandLocked />);
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Color de la interfaz»' }));
    expect(screen.getByText(/Con Auro la interfaz lleva los colores de su marca/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: /Color de la interfaz/ })).toBeNull();
  });
});
