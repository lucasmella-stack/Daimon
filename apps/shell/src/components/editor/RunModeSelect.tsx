import { useRef, useState } from 'react';
import { IconChevronDown } from '@tabler/icons-react';

import { readRunMode, RUN_MODES, saveRunMode, type RunMode } from '../../app/runMode';
import { Menu } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { FOCUS_RING } from '../ui/panel';

/**
 * El modo de ejecución del equipo, al lado del `+`: un chip con el modo y,
 * al tocarlo, el menú "Modo" con la descripción de cada uno y su número
 * (el número lo elige con el menú abierto), como el de Claude Code.
 */
export function RunModeSelect({ onChange }: { onChange?: (mode: RunMode) => void }) {
  const [mode, setMode] = useState<RunMode>(readRunMode);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const current = RUN_MODES.find((m) => m.value === mode) ?? RUN_MODES[0]!;

  const choose = (next: RunMode) => {
    setMode(next);
    saveRunMode(next);
    onChange?.(next);
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Modo: ${current.label}`}
        title={current.hint}
        className={`press flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-ink-faint transition hover:bg-field hover:text-ink-soft ${FOCUS_RING}`}
      >
        {current.label}
        <IconChevronDown size={12} />
      </button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} placement="top-start">
        <p className="px-3 pb-1 pt-1.5 text-xs text-ink-faint">Modo</p>
        <Menu
          aria-label="Modo"
          className="w-72"
          onClose={() => setOpen(false)}
          items={RUN_MODES.map((m, i) => ({
            id: m.value,
            label: m.label,
            hint: m.hint,
            checked: m.value === mode,
            shortcut: String(i + 1),
            onSelect: () => choose(m.value),
          }))}
        />
      </Popover>
    </>
  );
}
