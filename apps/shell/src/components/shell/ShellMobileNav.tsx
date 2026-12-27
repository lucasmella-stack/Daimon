import { IconBrain, IconPlus, IconRoute, IconSettings, IconTerminal } from '@tabler/icons-react';

import { isSurfaceEnabled } from '../../app/productProfile.js';
import type { HarbandStatus } from '../../harband/types.js';
import type { ShellView } from '../ShellSidebar.js';
import { HarbandIcon } from '../HarbandIcon.js';
import { ChatIcon } from '../icons/ChatIcon.js';
import { MobileNavButton } from './SidebarPrimitives.js';

interface ShellMobileNavProps {
  activeView: ShellView;
  harband: HarbandStatus;
  onSelectView: (view: ShellView) => void;
  onNewChat: () => void;
}

export function ShellMobileNav({
  activeView,
  harband,
  onSelectView,
  onNewChat,
}: ShellMobileNavProps) {
  return (
    <div className="flex items-center gap-1.5 rounded-2xl border border-edge bg-surface-raised/90 p-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.22)] backdrop-blur">
      <button
        type="button"
        onClick={onNewChat}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-ink-muted transition hover:bg-edge hover:text-ink-soft"
        aria-label="Nuevo chat"
      >
        <IconPlus size={18} stroke={1.75} />
      </button>
      <MobileNavButton
        label="Chat"
        active={activeView === 'chat'}
        icon={<ChatIcon size={16} stroke={1.75} />}
        onClick={() => onSelectView('chat')}
      />
      <MobileNavButton
        label="Editor"
        active={activeView === 'editor'}
        icon={<IconTerminal size={16} stroke={1.75} />}
        onClick={() => onSelectView('editor')}
      />
      {isSurfaceEnabled('kernel') && (
        <MobileNavButton
          label="Cerebro"
          active={activeView === 'kernel'}
          icon={<IconBrain size={16} stroke={1.75} />}
          onClick={() => onSelectView('kernel')}
        />
      )}
      {isSurfaceEnabled('router') && (
        <MobileNavButton
          label="Router"
          active={activeView === 'router'}
          icon={<IconRoute size={16} stroke={1.75} />}
          onClick={() => onSelectView('router')}
        />
      )}
      {isSurfaceEnabled('harband') && (
        <MobileNavButton
          label={harband.label}
          active={activeView === 'harband'}
          icon={<HarbandIcon className="h-5 w-8" tone="solid" />}
          onClick={() => onSelectView('harband')}
        />
      )}
      <button
        type="button"
        onClick={() => onSelectView('settings')}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
          activeView === 'settings' ? 'keycap text-ink' : 'border-transparent text-ink-muted hover:bg-field hover:text-ink-soft'
        }`}
        aria-label="Ajustes"
      >
        <IconSettings size={18} stroke={1.75} />
      </button>
    </div>
  );
}
