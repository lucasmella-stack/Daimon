import {
  IconBackpack,
  IconBike,
  IconDeviceMobile,
  IconDeviceWatch,
  IconKey,
  IconLungs,
  IconMapPin,
  IconPaw,
  IconWallet,
  type IconProps,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

import type { TagKind } from '../../app/radar';
import { HarbandIcon } from '../HarbandIcon';

interface KindVisual {
  Icon: ComponentType<IconProps>;
  /** Tailwind text-color token for the accent. */
  accent: string;
}

const KIND_VISUALS: Record<TagKind, KindVisual> = {
  telefono: { Icon: IconDeviceMobile, accent: 'text-cyan-300' },
  harband: { Icon: IconDeviceWatch, accent: 'text-indigo-300' },
  llaves: { Icon: IconKey, accent: 'text-amber-300' },
  mochila: { Icon: IconBackpack, accent: 'text-violet-300' },
  mascota: { Icon: IconPaw, accent: 'text-orange-300' },
  salud: { Icon: IconLungs, accent: 'text-sky-300' },
  bici: { Icon: IconBike, accent: 'text-emerald-300' },
  billetera: { Icon: IconWallet, accent: 'text-rose-300' },
  otro: { Icon: IconMapPin, accent: 'text-ink-muted' },
};

export function kindVisual(kind: TagKind): KindVisual {
  return KIND_VISUALS[kind] ?? KIND_VISUALS.otro;
}

interface KindIconProps {
  kind: TagKind;
  size?: number;
  className?: string;
}

/** Icon for a tracker. The D-Hårband uses its own solid-white wearable glyph. */
export function KindIcon({ kind, size = 16, className = '' }: KindIconProps) {
  if (kind === 'harband') {
    return (
      <HarbandIcon
        tone="solid"
        className={`shrink-0 ${className}`}
        style={{ width: size * 1.55, height: size }}
      />
    );
  }
  const { Icon, accent } = kindVisual(kind);
  return <Icon size={size} className={`${accent} ${className}`} />;
}
