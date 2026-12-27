// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { NavItem } from './SidebarPrimitives';

afterEach(cleanup);

/**
 * El pliegue calcado del *Sidebar collapse* de bencho.dev: lo que importa es
 * que el ícono no se mueva y que el texto se apague en su lugar, no que
 * desaparezca y re-centre todo de golpe.
 */
describe('NavItem en el riel', () => {
  it('plegada o abierta, la fila tiene el mismo relleno: el ícono no salta', () => {
    const { rerender } = render(<NavItem icon={<svg />} label="Proyectos" onClick={() => {}} />);
    const open = screen.getByRole('button', { name: 'Proyectos' }).className;
    rerender(<NavItem collapsed icon={<svg />} label="Proyectos" onClick={() => {}} />);
    const folded = screen.getByRole('button', { name: 'Proyectos' }).className;
    expect(folded).toBe(open);
  });

  it('plegada, la etiqueta sigue ahí pero apagada y fuera del lector: se desvanece, no se arranca', () => {
    render(<NavItem collapsed icon={<svg />} label="Proyectos" onClick={() => {}} />);
    const label = screen.getByText('Proyectos');
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect(label.className).toContain('opacity-0');
    // Con título, para que el riel se entienda sin texto.
    expect(screen.getByRole('button', { name: 'Proyectos' }).getAttribute('title')).toBe('Proyectos');
  });

  it('abierta, la etiqueta se ve y el botón no lleva título redundante', () => {
    render(<NavItem icon={<svg />} label="Proyectos" onClick={() => {}} />);
    expect(screen.getByText('Proyectos').className).toContain('opacity-100');
    expect(screen.getByRole('button', { name: 'Proyectos' }).getAttribute('title')).toBeNull();
  });

  it('plegada sigue respondiendo al toque', () => {
    const onClick = vi.fn();
    render(<NavItem collapsed icon={<svg />} label="Proyectos" onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Proyectos' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
