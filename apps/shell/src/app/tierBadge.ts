/** Shared tier badge metadata for model pricing display. */

export interface TierBadge {
  label: string;
  cls: string;
}

export const TIER_BADGES: Record<string, TierBadge> = {
  free: { label: 'Gratis', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25' },
  budget: { label: '$', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/25' },
  standard: { label: '$$', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/25' },
  premium: { label: '$$$', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/25' },
};

export function tierBadge(tier?: string): TierBadge | undefined {
  return tier ? TIER_BADGES[tier] : undefined;
}

/** Format context window size for display. */
export function formatContext(tokens?: number): string | undefined {
  if (!tokens) return undefined;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(0)}M tokens`;
  return `${(tokens / 1000).toFixed(0)}K tokens`;
}
