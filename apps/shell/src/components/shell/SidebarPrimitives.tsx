import { useRef, useState, type ReactNode } from 'react';
import { IconChevronUp, IconDeviceMobile, IconLogout, IconSettings, IconUser } from '@tabler/icons-react';

import type { AuthUser } from '../../app/auth.js';
import { PhonePairing } from '../bots/PhonePairing.js';
import { FOCUS_RING } from '../ui/panel.js';
import { Menu } from '../ui/Menu.js';
import { Popover } from '../ui/Popover.js';
import { foldClass } from './rail.js';

/** Texto que se apaga y se recorta con la barra: sin puntos suspensivos a mitad del pliegue. */
export function FoldLabel({ collapsed, children, className = '' }: { collapsed: boolean; children: ReactNode; className?: string }) {
  return (
    <span aria-hidden={collapsed || undefined} className={`min-w-0 overflow-hidden whitespace-nowrap ${foldClass(collapsed)} ${className}`}>
      {children}
    </span>
  );
}

/**
 * Una línea corta entre grupos que sólo se ve en el riel: lo que en la barra
 * abierta separan los títulos, en el riel lo separa esto. Ocupa siempre el
 * mismo alto, así plegar no mueve nada en vertical.
 */
export function RailDivider({ collapsed }: { collapsed: boolean }) {
  return (
    <div aria-hidden className="flex h-4 items-center justify-center">
      <span className={`h-px w-5 bg-divider ${foldClass(!collapsed)}`} />
    </div>
  );
}

export function ProfileMenu({
  settingsActive,
  onOpenSettings,
  user,
  onSignOut,
  collapsed = false,
}: {
  settingsActive: boolean;
  onOpenSettings: () => void;
  user: AuthUser | null;
  onSignOut: () => void;
  /** En el riel queda el avatar en su columna; nombre y flecha se pliegan. */
  collapsed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const displayName = user?.name || user?.email?.split('@')[0] || 'Daimon local';
  // Conectar el teléfono vive acá, con Ajustes: junto a «Bots» no se entendía.
  const [pairing, setPairing] = useState(false);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-current={settingsActive ? 'page' : undefined}
        onClick={() => setOpen(v => !v)}
        aria-label={collapsed ? `Cuenta: ${displayName}` : undefined}
        title={collapsed ? displayName : undefined}
        className={`flex w-full items-center gap-2.5 overflow-hidden rounded-lg px-2 py-2 transition hover:bg-edge ${FOCUS_RING}`}
      >
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-(--color-brand)/15 text-(--color-brand)">
          <IconUser size={14} stroke={2} />
        </div>
        <FoldLabel collapsed={collapsed} className="flex-1 text-left">
          <span className="block truncate text-sm text-ink-soft">{displayName}</span>
        </FoldLabel>
        <IconChevronUp
          size={16}
          stroke={1.75}
          className={`shrink-0 text-ink-faint transition-transform ${open ? '' : 'rotate-180'} ${foldClass(collapsed)}`}
        />
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="top-start"
      >
        <Menu
          aria-label="Cuenta"
          onClose={() => setOpen(false)}
          items={[
            {
              id: 'settings',
              label: 'Ajustes',
              icon: <IconSettings size={17} stroke={1.75} />,
              onSelect: onOpenSettings,
            },
            {
              id: 'phone',
              label: 'Conectar el teléfono',
              icon: <IconDeviceMobile size={17} stroke={1.75} />,
              onSelect: () => setPairing(true),
            },
            {
              id: 'signout',
              label: 'Cerrar sesión',
              icon: <IconLogout size={17} stroke={1.75} />,
              danger: true,
              onSelect: onSignOut,
            },
          ]}
        />
      </Popover>
      <PhonePairing open={pairing} onClose={() => setPairing(false)} />
    </>
  );
}

export function NavItem({
  icon,
  label,
  labelNode,
  active = false,
  collapsed = false,
  hint,
  badge,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  /** Lo que se ve, si no es el texto plano de `label` (que sigue siendo el nombre accesible). */
  labelNode?: ReactNode;
  active?: boolean;
  collapsed?: boolean;
  /** Keyboard shortcut shown at the right edge (e.g. "Ctrl+N"). */
  hint?: string;
  /** Small accent chip at the right edge (e.g. "Nuevo"). */
  badge?: string;
  onClick: () => void;
}) {
  // Mismo relleno plegada o no: el ícono no se mueve, sólo se recorta el resto.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
      className={`flex w-full items-center gap-3 overflow-hidden rounded-lg border px-2.5 py-2 text-left text-sm transition ${
        active
          ? 'keycap text-ink'
          : 'border-transparent text-ink-muted hover:bg-edge/50 hover:text-ink-soft'
      }`}
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
        {icon}
      </span>
      <FoldLabel collapsed={collapsed} className="flex-1">{labelNode ?? label}</FoldLabel>
      {hint && (
        <span className={`ml-auto shrink-0 text-2xs text-ink-faint ${foldClass(collapsed)}`}>{hint}</span>
      )}
      {badge && (
        <span className={`ml-auto shrink-0 rounded-full bg-(--color-brand)/15 px-1.5 py-0.5 text-2xs font-medium text-(--color-brand) ${foldClass(collapsed)}`}>
          {badge}
        </span>
      )}
    </button>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-3 py-1 text-2xs font-medium uppercase tracking-wider text-ink-faint">
      {children}
    </p>
  );
}

export function MobileNavButton({
  label,
  active,
  icon,
  onClick,
}: {
  label: string;
  active: boolean;
  icon?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${
        active ? 'keycap text-ink' : 'border-transparent text-ink-muted hover:bg-edge/50 hover:text-ink-soft'
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
