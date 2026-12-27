// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { SidebarRestore } from './SidebarRestore';

afterEach(cleanup);

describe('SidebarRestore', () => {
  it('vuelve a abrir la barra y abre una sesión nueva', () => {
    const onExpand = vi.fn();
    const onNewSession = vi.fn();
    render(<SidebarRestore onExpand={onExpand} onNewSession={onNewSession} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar la barra' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nueva sesión' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });
});
