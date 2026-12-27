// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { ProviderLogo } from './ProviderLogo';

afterEach(cleanup);

describe('ProviderLogo', () => {
  it('un logo a color es una imagen con su archivo', () => {
    const { container } = render(<ProviderLogo provider={{ id: 'deepseek', name: 'DeepSeek', logo: 'deepseek.svg' }} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/providers/deepseek.svg');
  });

  // Los de un solo tono se pintan con el color del texto usando el SVG de máscara:
  // como imagen negra no se verían en los temas oscuros.
  it('un logo de un solo tono se pinta como máscara, no como imagen', () => {
    const { container } = render(<ProviderLogo provider={{ id: 'openai', name: 'OpenAI', logo: 'openai.svg', mono: true }} size={30} />);
    const mark = container.querySelector('[data-provider-logo="openai"]') as HTMLElement;
    expect(container.querySelector('img')).toBeNull();
    expect(mark.style.mask || mark.style.webkitMask || mark.getAttribute('style')).toContain('/providers/openai.svg');
    expect(mark.style.width).toBe('30px');
  });

  it('sin logo (el personalizado) dibuja el enchufe, no un hueco', () => {
    const { container } = render(<ProviderLogo provider={{ id: 'custom', name: 'Personalizado' }} />);
    expect(container.querySelector('svg[data-provider-logo="custom"]')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
