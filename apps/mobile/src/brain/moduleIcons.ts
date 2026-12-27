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
} from "@tabler/icons-react-native";
import { moduleIconName, moduleIconNameById, type KernelModule } from "@daimon/core";

/**
 * Cada nombre de ícono del core (`moduleIconName`) con su componente del teléfono: el mismo mapa
 * que el escritorio (`components/kernel/moduleIcon.tsx`). El test controla que no falte ninguno.
 */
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

export function moduleIcon(module: KernelModule): Icon {
  return MODULE_ICONS[moduleIconName(module)] ?? IconPuzzle;
}

export function moduleIconById(id: string): Icon {
  return MODULE_ICONS[moduleIconNameById(id)] ?? IconPuzzle;
}
