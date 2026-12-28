// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectChip } from './ProjectChip';

afterEach(cleanup);

const workspaces = [
  { id: '', label: 'daimon', hint: 'repo completo' },
  { id: 'repos/tienda', label: 'tienda', hint: 'repo clonado' },
];

describe('ProjectChip: en qué carpeta nace la sesión', () => {
  it('dice la carpeta y deja elegir otra o abrir una de la computadora', () => {
    const onSelect = vi.fn();
    const onOpenLocalFolder = vi.fn();
    render(
      <ProjectChip label="daimon" workspace="" workspaces={workspaces} onSelect={onSelect} onOpenLocalFolder={onOpenLocalFolder} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    fireEvent.click(screen.getByText('tienda'));
    expect(onSelect).toHaveBeenCalledWith('repos/tienda');

    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    fireEvent.click(screen.getByText('Abrir carpeta…'));
    expect(onOpenLocalFolder).toHaveBeenCalled();
  });
});

// Lucas, 3/12: el desplegable de carpeta se abría enorme; ahora busca y tiene alto tope.
describe('ProjectChip: chico y con buscador', () => {
  it('el buscador filtra la lista y «Abrir carpeta…» queda siempre', () => {
    render(
      <ProjectChip label="daimon" workspace="" workspaces={workspaces} onSelect={() => {}} onOpenLocalFolder={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    const buscar = screen.getByRole('searchbox', { name: 'Buscar carpeta' });
    expect(document.activeElement).toBe(buscar);
    fireEvent.change(buscar, { target: { value: 'TIEN' } });
    expect(screen.getByText('tienda')).toBeTruthy();
    expect(screen.queryByText('repo completo')).toBeNull();
    expect(screen.getByText('Abrir carpeta…')).toBeTruthy();
    fireEvent.change(buscar, { target: { value: 'nada-así' } });
    expect(screen.getByText('Ninguna carpeta se llama así.')).toBeTruthy();
  });

  it('sin ninguna carpeta todavía no dice que falta una: nadie buscó nada', () => {
    render(<ProjectChip label="Elegir carpeta" workspace="" workspaces={[]} onSelect={() => {}} onOpenLocalFolder={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: Elegir carpeta' }));
    expect(screen.getByText('Abrir carpeta…')).toBeTruthy();
    expect(screen.queryByText('Ninguna carpeta se llama así.')).toBeNull();
  });

  it('«Abrir carpeta…» va separado por una línea, y al cerrar la búsqueda se vacía', () => {
    render(
      <ProjectChip label="daimon" workspace="" workspaces={workspaces} onSelect={() => {}} onOpenLocalFolder={() => {}} />,
    );
    const chip = screen.getByRole('button', { name: 'Carpeta: daimon' });
    fireEvent.click(chip);
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar carpeta' }), { target: { value: 'TIEN' } });
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect((screen.getByRole('searchbox', { name: 'Buscar carpeta' }) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('repo completo')).toBeTruthy();
  });

  it('una línea por carpeta: sólo la del repo entero lleva descripción', () => {
    render(
      <ProjectChip label="daimon" workspace="" workspaces={workspaces} onSelect={() => {}} onOpenLocalFolder={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    expect(screen.getByText('repo completo')).toBeTruthy();
    expect(screen.queryByText('repo clonado')).toBeNull();
  });
});

// El /optimus del 3/12: con dos menús, desde el buscador las flechas no hacían nada.
describe('ProjectChip: con el teclado', () => {
  it('↓ desde el buscador entra a la lista, se llega a «Abrir carpeta…» y ↑ arriba vuelve al buscador', () => {
    const onOpenLocalFolder = vi.fn();
    render(
      <ProjectChip label="daimon" workspace="" workspaces={workspaces} onSelect={() => {}} onOpenLocalFolder={onOpenLocalFolder} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    const buscar = screen.getByRole('searchbox', { name: 'Buscar carpeta' });
    fireEvent.keyDown(buscar, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'Carpeta' });
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(buscar);
    fireEvent.keyDown(buscar, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'End' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(onOpenLocalFolder).toHaveBeenCalled();
  });

  it('busca sin tildes ni mayúsculas, como el de modelos', () => {
    render(
      <ProjectChip label="daimon" workspace="" workspaces={[...workspaces, { id: 'repos/canción', label: 'canción', hint: '' }]} onSelect={() => {}} onOpenLocalFolder={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: daimon' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar carpeta' }), { target: { value: 'CANCION' } });
    expect(screen.getByText('canción')).toBeTruthy();
    expect(screen.queryByText('tienda')).toBeNull();
  });
});
