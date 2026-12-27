// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';

import { DESKTOP_QUERY, DesktopOnly } from './DesktopOnly';

function mockViewport(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query === DESKTOP_QUERY && desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

/** Un hijo con efectos, como la barra: lo que importa es si se monta, no si se ve. */
function Probe({ onMount }: { onMount: () => void }) {
  useEffect(onMount, [onMount]);
  return <span>barra</span>;
}

afterEach(cleanup);

describe('DesktopOnly', () => {
  it('en el celular no monta a sus hijos: sus efectos (git, fetches) no corren', () => {
    mockViewport(false);
    const onMount = vi.fn();
    render(<DesktopOnly><Probe onMount={onMount} /></DesktopOnly>);
    expect(screen.queryByText('barra')).toBeNull();
    expect(onMount).not.toHaveBeenCalled();
  });

  it('en escritorio los monta', () => {
    mockViewport(true);
    const onMount = vi.fn();
    render(<DesktopOnly><Probe onMount={onMount} /></DesktopOnly>);
    expect(screen.getByText('barra')).toBeTruthy();
    expect(onMount).toHaveBeenCalled();
  });
});
