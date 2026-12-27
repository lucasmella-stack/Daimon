import {
  IconBook,
  IconBrain,
  IconBug,
  IconCode,
  IconMessage,
  IconRocket,
  IconSparkles,
  IconTerminal2,
} from '@tabler/icons-react';
import type { ConversationColorId, ConversationIconId } from '@daimon/core';

export const CONVERSATION_ICONS: Array<{ id: ConversationIconId; label: string }> = [
  { id: 'message', label: 'Chat' },
  { id: 'code', label: 'Código' },
  { id: 'sparkles', label: 'Idea' },
  { id: 'brain', label: 'Cerebro' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'bug', label: 'Bug' },
  { id: 'rocket', label: 'Lanzar' },
  { id: 'book', label: 'Docs' },
];

export const CONVERSATION_COLORS: Array<{ id: ConversationColorId; label: string; swatch: string }> = [
  { id: 'slate', label: 'Gris', swatch: 'bg-slate-400' },
  { id: 'indigo', label: 'Índigo', swatch: 'bg-indigo-400' },
  { id: 'cyan', label: 'Cian', swatch: 'bg-cyan-400' },
  { id: 'emerald', label: 'Verde', swatch: 'bg-emerald-400' },
  { id: 'amber', label: 'Ámbar', swatch: 'bg-amber-400' },
  { id: 'rose', label: 'Rosa', swatch: 'bg-rose-400' },
  { id: 'fuchsia', label: 'Fucsia', swatch: 'bg-fuchsia-400' },
];

export const CONVERSATION_COLOR_CLASSES: Record<ConversationColorId, {
  icon: string;
  title: string;
  activeBg: string;
  ring: string;
}> = {
  // Light uses solid -600/-700 tones (the old -100/-200 vanished on the white
  // skin); dark keeps the airy light tones. Driven by the @custom-variant dark.
  slate: {
    icon: 'text-slate-500 dark:text-slate-300',
    title: 'text-slate-600 dark:text-ink-muted',
    activeBg: 'bg-slate-400/12',
    ring: 'ring-slate-300/30',
  },
  indigo: {
    icon: 'text-indigo-600 dark:text-indigo-300',
    title: 'text-indigo-700 dark:text-indigo-200',
    activeBg: 'bg-indigo-500/15',
    ring: 'ring-indigo-300/35',
  },
  cyan: {
    icon: 'text-cyan-600 dark:text-cyan-300',
    title: 'text-cyan-700 dark:text-cyan-100',
    activeBg: 'bg-cyan-500/12',
    ring: 'ring-cyan-300/35',
  },
  emerald: {
    icon: 'text-emerald-600 dark:text-emerald-300',
    title: 'text-emerald-700 dark:text-emerald-100',
    activeBg: 'bg-emerald-500/12',
    ring: 'ring-emerald-300/35',
  },
  amber: {
    icon: 'text-amber-600 dark:text-amber-300',
    title: 'text-amber-700 dark:text-amber-100',
    activeBg: 'bg-amber-500/12',
    ring: 'ring-amber-300/35',
  },
  rose: {
    icon: 'text-rose-600 dark:text-rose-300',
    title: 'text-rose-700 dark:text-rose-100',
    activeBg: 'bg-rose-500/12',
    ring: 'ring-rose-300/35',
  },
  fuchsia: {
    icon: 'text-fuchsia-600 dark:text-fuchsia-300',
    title: 'text-fuchsia-700 dark:text-fuchsia-100',
    activeBg: 'bg-fuchsia-500/12',
    ring: 'ring-fuchsia-300/35',
  },
};

export function conversationColorClasses(color: ConversationColorId | undefined) {
  return CONVERSATION_COLOR_CLASSES[color ?? 'slate'];
}

export function ConversationIcon({ id, size = 13 }: { id?: ConversationIconId; size?: number }) {
  switch (id) {
    case 'code':
      return <IconCode size={size} />;
    case 'sparkles':
      return <IconSparkles size={size} />;
    case 'brain':
      return <IconBrain size={size} />;
    case 'terminal':
      return <IconTerminal2 size={size} />;
    case 'bug':
      return <IconBug size={size} />;
    case 'rocket':
      return <IconRocket size={size} />;
    case 'book':
      return <IconBook size={size} />;
    case 'message':
    default:
      return <IconMessage size={size} />;
  }
}
