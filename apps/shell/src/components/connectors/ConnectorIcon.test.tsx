// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import * as simpleIcons from 'simple-icons';
import { CONNECTOR_LOGOS, MAIL_LOGOS } from '@daimon/core';

import { CONNECTORS } from '../../app/connectors';
import { ConnectorIcon } from './ConnectorIcon';

afterEach(cleanup);

describe('ConnectorIcon', () => {
  it('cada complemento tiene su logo y los de marca van con su color oficial', () => {
    const fills: Record<string, string | null> = {};
    for (const c of CONNECTORS) {
      const { container, unmount } = render(<ConnectorIcon id={c.id} />);
      const svg = container.querySelector('svg');
      expect(svg, c.id).not.toBeNull();
      fills[c.id] = svg!.getAttribute('fill');
      unmount();
    }
    expect(fills.cloudflare).toBe('#F38020');
    expect(fills.supabase).toBe('#3FCF8E');
    expect(fills.stripe).toBe('#635BFF');
    // Negros de marca: siguen el color del texto para verse en el tema oscuro.
    expect(fills.github).toBe('currentColor');
    expect(fills.vercel).toBe('currentColor');
    expect(fills.linear).toBe('#5E6AD2');
    expect(fills.canva).toBe('#00C4CC');
    expect(fills.notion).toBe('currentColor');
  });

  it('los nuevos: color de marca, negro de marca en el color del texto, y sin logo su inicial', () => {
    const svg = (id: Parameters<typeof ConnectorIcon>[0]['id']) => {
      const { container, unmount } = render(<ConnectorIcon id={id} />);
      const found = container.querySelector('svg')!;
      const seen = { fill: found.getAttribute('fill'), initial: found.getAttribute('data-initial'), text: found.textContent };
      unmount();
      return seen;
    };
    expect(svg('figma').fill).toBe('#F24E1E');
    expect(svg('gitlab').fill).toBe('#FC6D26');
    // PlanetScale y Sanity son negros: con su color no se verían en el tema oscuro.
    expect(svg('planetscale').fill).toBe('currentColor');
    expect(svg('sanity').fill).toBe('currentColor');
    // El rojo puro de YouTube no es oscuro aunque su luminancia dé baja (14/12: salía blanco).
    expect(svg('youtube').fill).toBe('#FF0000');
    // Prisma es un gris pizarra casi negro: sigue en el color del texto.
    expect(svg('prisma').fill).toBe('currentColor');
    expect(svg('monday')).toMatchObject({ initial: 'm', text: 'm' });
    expect(svg('context7')).toMatchObject({ initial: '7', text: '7' });
    // Ninguno cae en el ícono genérico de servidor.
    for (const c of CONNECTORS) {
      const { container, unmount } = render(<ConnectorIcon id={c.id} />);
      expect(container.querySelector('svg.tabler-icon-server-2'), c.id).toBeNull();
      unmount();
    }
  });

  it('los trazos compartidos con el teléfono siguen siendo los oficiales, con su color', () => {
    const oficiales = new Map(Object.values(simpleIcons).map((icon) => [icon.path, `#${icon.hex}`]));
    for (const [id, logo] of Object.entries({ ...CONNECTOR_LOGOS, ...MAIL_LOGOS })) {
      expect(oficiales.has(logo.path), id).toBe(true);
      if (logo.color) expect(logo.color, id).toBe(oficiales.get(logo.path));
    }
  });

  it('D-Control lleva su gamepad en el color del texto', () => {
    const { container } = render(<ConnectorIcon id="d-control" />);
    const svg = container.querySelector('svg[data-dcontrol-icon]');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('fill')).toBe('currentColor');
  });
});
