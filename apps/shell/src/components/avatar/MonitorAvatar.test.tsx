// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { MonitorAvatar } from './MonitorAvatar';

afterEach(cleanup);

describe('MonitorAvatar', () => {
  it('monta la carcasa y los dos ojos del estilo elegido', () => {
    const { container } = render(<MonitorAvatar eyeStyle="ada" />);
    const root = container.querySelector('[data-eye-style]');
    expect(root?.getAttribute('data-eye-style')).toBe('ada');
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
    expect(container.querySelector('[data-eye="left"]')).toBeTruthy();
    expect(container.querySelector('[data-eye="right"]')).toBeTruthy();
  });

  it('cambiar de estilo no remonta la carcasa', () => {
    const { container, rerender } = render(<MonitorAvatar eyeStyle="daimon" />);
    const canvas = container.querySelector('canvas');
    rerender(<MonitorAvatar eyeStyle="marvin" />);
    expect(container.querySelector('[data-eye-style]')?.getAttribute('data-eye-style')).toBe('marvin');
    expect(container.querySelector('canvas')).toBe(canvas);
  });

  it('el halo sigue la voz de Daimon, no el micrófono', () => {
    const voiceVar = (el: Element | null) => (el as HTMLElement).style.getPropertyValue('--voice');
    const { container, rerender } = render(<MonitorAvatar eyeStyle="daimon" state="listening" amplitude={0.8} />);
    expect(voiceVar(container.querySelector('[data-eye-style]'))).toBe('0.00');
    rerender(<MonitorAvatar eyeStyle="daimon" state="speaking" amplitude={0.8} />);
    expect(voiceVar(container.querySelector('[data-eye-style]'))).toBe('0.80');
  });
});
