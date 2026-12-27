import {
  IconApi,
  IconBluetooth,
  IconBolt,
  IconBrandDocker,
  IconBrandGit,
  IconBrandGithub,
  IconBrandNextjs,
  IconBrandPnpm,
  IconBrandReact,
  IconBrandRust,
  IconBrandTailwind,
  IconBrandTypescript,
  IconBrandVite,
  IconBulb,
  IconCloud,
  IconCode,
  IconComponents,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconMasksTheater,
  IconMoodHappy,
  IconPackage,
  IconPuzzle,
  IconServer,
  IconShieldCheck,
  IconTable,
  IconTerminal2,
  IconTestPipe,
  IconTool,
  IconWand,
  IconWorldWww,
  type Icon,
} from '@tabler/icons-react';

import { moduleIconName, moduleIconNameById, type KernelModule } from '@daimon/core';

// El mapa vive en el core (`moduleIconName`), por el nombre del ícono: el teléfono lo resuelve con
// su paquete de íconos. Acá, cada nombre con su componente.
export const MODULE_ICONS: Record<string, Icon> = {
  IconApi,
  IconBluetooth,
  IconBolt,
  IconBrandDocker,
  IconBrandGit,
  IconBrandGithub,
  IconBrandNextjs,
  IconBrandPnpm,
  IconBrandReact,
  IconBrandRust,
  IconBrandTailwind,
  IconBrandTypescript,
  IconBrandVite,
  IconBulb,
  IconCloud,
  IconCode,
  IconComponents,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconMasksTheater,
  IconMoodHappy,
  IconPackage,
  IconPuzzle,
  IconServer,
  IconShieldCheck,
  IconTable,
  IconTerminal2,
  IconTestPipe,
  IconTool,
  IconWand,
  IconWorldWww,
};

/** El ícono de un módulo; los que no tienen uno propio usan el genérico. */
export function moduleIcon(module: KernelModule): Icon {
  return MODULE_ICONS[moduleIconName(module)] ?? IconPuzzle;
}

/** El ícono por el nombre solo, para donde no hay módulo cargado (uno que el kernel nombra y falta instalar). */
export function moduleIconById(id: string): Icon {
  return MODULE_ICONS[moduleIconNameById(id)] ?? IconPuzzle;
}
