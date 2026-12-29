// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import kimi from '../../../public/providers/moonshot.svg?raw';
import kimiOnLight from '../../../public/providers/moonshot-light.svg?raw';
import { contrastWithWhite } from '../../app/colorOnLight';
import { API_PROVIDERS, SUBSCRIPTION_CLIS } from '../../app/providers/catalog';
import { COQUI_LOGO } from '../../app/speechModels';
import { ProviderLogo } from './ProviderLogo';

const files = import.meta.glob<string>('../../../public/providers/*.svg', { query: '?raw', import: 'default', eager: true });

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

  // La K de Kimi es blanca: en los temas claros desaparecía y quedaba suelto el punto azul.
  it.each(['moonshot', 'kimi-code'])('%s lleva un archivo para los temas claros y otro para los oscuros', (id) => {
    const { container } = render(<ProviderLogo provider={API_PROVIDERS.find((p) => p.id === id)!} size={30} />);
    const images = [...container.querySelectorAll('img')];
    const onLight = images.find((img) => img.classList.contains('dark:hidden'));
    const onDark = images.find((img) => img.classList.contains('hidden') && img.classList.contains('dark:block'));

    expect(images).toHaveLength(2);
    expect(onLight?.getAttribute('src')).toBe('/providers/moonshot-light.svg');
    expect(onDark?.getAttribute('src')).toBe('/providers/moonshot.svg');
    expect(onLight?.getAttribute('width')).toBe('30');
    expect(kimi).toMatch(/fill="#fff"/);
    expect(kimiOnLight).not.toMatch(/fill="(#fff|white)/i);
  });

  // NVIDIA y Coqui son de un solo verde claro: sobre blanco no llegaban al mínimo de un ícono (3:1).
  it.each([...API_PROVIDERS, ...SUBSCRIPTION_CLIS, COQUI_LOGO].filter((p) => p.logo && !p.mono).map((p) => [p.name, p] as const))(
    '%s se distingue sobre un tema claro',
    (_, { logo, logoOnLight }) => {
      const colors = files[`../../../public/providers/${logoOnLight ?? logo}`]!.match(/#[0-9a-f]{6}\b/gi) ?? [];
      expect(Math.max(...colors.map(contrastWithWhite))).toBeGreaterThanOrEqual(3);
    },
  );

  it('sin logo (el personalizado) dibuja el enchufe, no un hueco', () => {
    const { container } = render(<ProviderLogo provider={{ id: 'custom', name: 'Personalizado' }} />);
    expect(container.querySelector('svg[data-provider-logo="custom"]')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
