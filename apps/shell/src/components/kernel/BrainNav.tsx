import { IconBrain, IconCpu, IconCube, IconHelp, IconPlug } from '@tabler/icons-react';

import { setBrainTab, useBrainTab, type BrainTab } from '../../hooks/useBrainTab';
import { setHelpOpen } from '../../hooks/useHelpOpen';
import { NavItem } from '../shell/SidebarPrimitives.js';
import { isSurfaceEnabled } from '../../app/productProfile.js';
import { ModulesIcon } from '../icons/ModulesIcon';

/**
 * Navegación de Cerebro: Kernel, misMEM, Modelos, Conexiones y Módulos, y aparte
 * lo que se le pide a Daimon (Ideas, Ayuda). Los módulos
 * (spores) — la lista con su encendido, "Módulo nuevo" y el detalle del
 * seleccionado — se mudaron enteros a Módulos (ver MODULOS-BRIEF.md),
 * así que esta barra ya no carga `useKernelModules` ni dibuja nada de eso.
 */
export function BrainNav({
  collapsed,
  activeView,
  onSelectView,
}: {
  collapsed: boolean;
  activeView?: string;
  /** Módulos es una vista propia del shell, no una pestaña interna del panel. */
  onSelectView?: (view: 'customize' | 'kernel') => void;
}) {
  const brainTab = useBrainTab();
  // Con Módulos al frente, la pestaña interna del panel sigue guardada
  // (vuelve a ella al regresar), pero no es lo que se ve: marcarla dejaba dos
  // entradas seleccionadas a la vez.
  const tab: BrainTab | null = activeView === 'customize' ? null : brainTab;

  // Estas pestañas dibujan el panel del Cerebro, que sólo está en pantalla en
  // la vista `kernel`. Si el clic llega estando en `customize` (Módulos),
  // sin este selectView el panel cambia de pestaña detrás de una vista que no
  // se ve: hay que traer la vista `kernel` al frente además de elegir la
  // pestaña.
  const selectTab = (next: BrainTab) => {
    setBrainTab(next);
    onSelectView?.('kernel');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-2 space-y-0.5">
        <NavItem
          collapsed={collapsed}
          icon={<IconCpu size={18} stroke={1.75} />}
          label="Kernel"
          active={tab === 'kernel'}
          onClick={() => selectTab('kernel')}
        />
        <NavItem
          collapsed={collapsed}
          icon={<IconBrain size={18} stroke={1.75} />}
          label="misMEM"
          active={tab === 'memory'}
          onClick={() => selectTab('memory')}
        />
        <NavItem
          collapsed={collapsed}
          icon={<IconCube size={18} stroke={1.75} />}
          label="Modelos"
          active={tab === 'models'}
          onClick={() => selectTab('models')}
        />
        <NavItem
          collapsed={collapsed}
          icon={<IconPlug size={18} stroke={1.75} />}
          label="Conexiones"
          active={tab === 'connectors'}
          onClick={() => selectTab('connectors')}
        />
        {onSelectView && isSurfaceEnabled('customize') && (
          <NavItem
            collapsed={collapsed}
            icon={<ModulesIcon size={18} stroke={1.75} />}
            label="Módulos"
            active={activeView === 'customize'}
            onClick={() => onSelectView('customize')}
          />
        )}
      </div>
      {/* Ayuda no es una sección: hace algo (explica lo que señalás). Va aparte, debajo de una línea,
          para no leerse como una pantalla más (19/11). El botón «Ideas» que estaba acá se sacó el
          22/11: las ideas se configuran en Ajustes → Proactividad y se piden con Alt+I. */}
      <div aria-label="Pedirle a Daimon" role="group" className="mx-2 mt-2 space-y-0.5 border-t border-edge pt-2">
        {/* Daimon aparece en su rincón y explica lo que señalás (DaimonHelp). */}
        <NavItem
          collapsed={collapsed}
          icon={<IconHelp size={18} stroke={1.75} />}
          label="Ayuda"
          onClick={() => setHelpOpen(true)}
        />
      </div>
    </div>
  );
}
