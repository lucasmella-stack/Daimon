import { IconBrandAws, IconServer2 } from '@tabler/icons-react';
import type { CSSProperties } from 'react';
import { colorOnLight } from '../../app/colorOnLight';
import { DControlIcon } from '../icons/DControlIcon';
import { CONNECTOR_INITIALS, CONNECTOR_LOGOS } from '@daimon/core';

import type { ConnectorId } from '../../app/connectors';

/** El color para los temas claros viaja en una variable: `index.css` lo usa sólo ahí. */
const brandLogo = (color: string) => ({
  className: 'brand-logo',
  style: { '--brand-on-light': colorOnLight(color) } as CSSProperties,
});

/**
 * El logo de un servicio, con su color de marca (`CONNECTOR_LOGOS`, los mismos en el teléfono). AWS no
 * está en simple-icons (Amazon lo pidió retirar): va su marca de Tabler con el naranja oficial.
 * D-Control lleva su propio gamepad, en el color del texto.
 */
export function ConnectorIcon({ id, size = 16 }: { id: ConnectorId; size?: number }) {
  const brand = CONNECTOR_LOGOS[id];
  if (brand) {
    return (
      <svg
        role="img"
        aria-hidden
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill={brand.color ?? 'currentColor'}
        {...(brand.color ? brandLogo(brand.color) : { className: 'text-ink' })}
      >
        <path d={brand.path} />
      </svg>
    );
  }
  if (id === 'aws' || id === 'aws-docs') return <IconBrandAws size={size + 2} stroke={1.75} color="#FF9900" {...brandLogo('#FF9900')} />;
  if (id === 'd-control') return <DControlIcon size={size} className="text-ink" />;
  // Canva no está en simple-icons: su inicial sobre un círculo de su color.
  if (id === 'canva')
    return (
      <svg role="img" aria-hidden viewBox="0 0 24 24" width={size} height={size} fill="#00C4CC" {...brandLogo('#00C4CC')}>
        <circle cx="12" cy="12" r="12" />
        <text x="12" y="16.5" textAnchor="middle" fontSize="13" fontWeight="700" fill="#fff" fontFamily="sans-serif">
          C
        </text>
      </svg>
    );
  const initial = CONNECTOR_INITIALS[id];
  if (initial)
    return (
      <svg role="img" aria-hidden viewBox="0 0 24 24" width={size} height={size} className="text-ink-soft" data-initial={initial}>
        <circle cx="12" cy="12" r="11" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <text x="12" y="16.5" textAnchor="middle" fontSize="13" fontWeight="700" fill="currentColor" fontFamily="sans-serif">
          {initial}
        </text>
      </svg>
    );
  return <IconServer2 size={size} stroke={1.75} color="#5B8DEF" {...brandLogo('#5B8DEF')} />;
}
