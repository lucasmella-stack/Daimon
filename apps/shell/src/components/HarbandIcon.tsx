import type { CSSProperties } from 'react';

interface HarbandIconProps {
  className?: string;
  tone?: 'solid' | 'subtle' | 'active' | 'hero';
  style?: CSSProperties;
}

const TONE_CLASS: Record<NonNullable<HarbandIconProps['tone']>, string> = {
  solid: 'harband-icon--solid',
  subtle: 'harband-icon--subtle',
  active: 'harband-icon--active',
  hero: 'harband-icon--hero',
};

export function HarbandIcon({ className = '', tone = 'subtle', style }: HarbandIconProps) {
  return <span aria-hidden className={`harband-icon ${TONE_CLASS[tone]} ${className}`} style={style} />;
}
