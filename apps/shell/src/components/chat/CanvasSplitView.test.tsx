// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { CanvasSplitView } from './CanvasSplitView';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('CanvasSplitView con teclado', () => {
  it('el divisor se mueve con las flechas, avisa su valor y no se pasa de los límites', () => {
    render(<CanvasSplitView chat={<div />} side={<div />} />);
    const divider = screen.getByRole('separator');

    expect(divider.tabIndex).toBe(0);
    expect(divider.getAttribute('aria-valuenow')).toBe('38');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('40');
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(divider.getAttribute('aria-valuenow')).toBe('36');
    for (let i = 0; i < 40; i++) fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('75');
  });
});
