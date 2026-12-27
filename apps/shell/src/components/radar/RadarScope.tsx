import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

import { presenceFor, ringAngle, type RadarTag, type TagPresence } from '../../app/radar';
import { KindIcon } from './iconForKind';
import { BrandMark } from '../BrandMark';

interface RadarScopeProps {
  tags: RadarTag[];
  now: number;
  distanceOf: (tag: RadarTag) => number | null;
  onSelect: (tag: RadarTag) => void;
  ringingId: string | null;
  alarmingId: string | null;
  /** Mapping mode: a sweep beam rotates over the scope. */
  sweeping?: boolean;
  bubble?: ReactNode;
}

const PRESENCE_RADIUS: Record<TagPresence, number> = {
  cerca: 18,
  lejos: 32,
  'sin-senal': 45,
};

/** Distance (m) → ring radius %, so a live tag pulls in as it gets closer. */
function radiusForDistance(distance: number): number {
  const clamped = Math.min(30, Math.max(0, distance));
  return 8 + (clamped / 30) * 38;
}

/** The scope: concentric 1px rings, the daimon sphere at the center, blips around. */
export function RadarScope({
  tags,
  now,
  distanceOf,
  onSelect,
  ringingId,
  alarmingId,
  sweeping = false,
  bubble,
}: RadarScopeProps) {
  return (
    <div className="relative aspect-square w-full max-w-sm">
      <span className="absolute inset-0 rounded-full border border-divider" />
      <span className="absolute inset-[16%] rounded-full border border-divider" />
      <span className="absolute inset-[32%] rounded-full border border-divider" />

      {sweeping && (
        <motion.span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full"
          style={{
            background:
              'conic-gradient(from 0deg, rgba(129,140,248,0.32), rgba(129,140,248,0.04) 28%, transparent 42%)',
          }}
          animate={{ rotate: 360 }}
          transition={{ duration: 4, repeat: Infinity, ease: 'linear' }}
        />
      )}

      <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
        {bubble ?? <BrandMark alt="daimon" className="h-11 w-11" />}
      </span>

      {tags.map((tag) => {
        const distance = distanceOf(tag);
        const presence = presenceFor(tag, now);
        const radiusPct = distance != null ? radiusForDistance(distance) : PRESENCE_RADIUS[presence];
        const angle = (ringAngle(tag.id) * Math.PI) / 180;
        const left = 50 + radiusPct * Math.cos(angle);
        const top = 50 + radiusPct * Math.sin(angle);
        const offline = tag.connectionStatus !== 'connected' && presence === 'sin-senal';

        return (
          <button
            key={tag.id}
            type="button"
            onClick={() => onSelect(tag)}
            title={`${tag.name}${distance != null ? ` · ${distance.toFixed(1)} m` : ''}`}
            style={{ left: `${left}%`, top: `${top}%` }}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-edge bg-surface-raised p-1.5 transition hover:scale-110 ${
              offline ? 'opacity-50 grayscale' : ''
            } ${ringingId === tag.id || alarmingId === tag.id ? 'animate-bounce ring-2 ring-indigo-400/60' : ''}`}
          >
            <KindIcon kind={tag.kind} size={16} />
          </button>
        );
      })}
    </div>
  );
}
