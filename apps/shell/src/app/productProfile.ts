import type { ShellView } from "../components/ShellSidebar";

export type ProductProfile = "workbench" | "full";

/** Every top-level surface the shell can render. `full` enables all of them. */
const ALL_SURFACES: readonly ShellView[] = [
  "chat",
  "bots",
  "projects",
  "memory",
  "editor",
  "settings",
  "radar",
  "house",
  "harband",
  "servers",
  "kernel",
  "router",
  "automations",
  "customize",
];

/**
 * Workbench is the launch profile: only the core surfaces are top-level.
 * Browser / computer-use / code-agent / terminal / models / misMEM / routing /
 * spores remain available *inside* chat and editor — they are capabilities,
 * not top-level panels, so they are not listed here.
 */
const WORKBENCH_SURFACES: readonly ShellView[] = [
  "chat",
  // Los bots: se entra desde la barra del chat (botón Bots y la lista).
  "bots",
  // Proyectos: el RAG documental de Nacho (MonkeyGrab). Sin el motor instalado, el panel lo dice.
  "projects",
  "memory",
  "editor",
  "settings",
  // Servidores: la web de D-Control dentro de Daimon; sin conector, pide conectarlo.
  "servers",
  "kernel",
  // Módulos no es una pestaña de arriba: se entra desde el menú del
  // Cerebro. Estaba fuera del perfil, así que su entrada no se dibujaba nunca
  // y la pantalla era inalcanzable.
  "customize",
];

const PROFILE_SURFACES: Record<ProductProfile, readonly ShellView[]> = {
  workbench: WORKBENCH_SURFACES,
  full: ALL_SURFACES,
};

const ENABLED: Record<ProductProfile, ReadonlySet<ShellView>> = {
  workbench: new Set(WORKBENCH_SURFACES),
  full: new Set(ALL_SURFACES),
};

/** Parse the build-time profile, defaulting to the launch profile. */
export function resolveProductProfile(raw?: string | null): ProductProfile {
  return raw?.trim().toLowerCase() === "full" ? "full" : "workbench";
}

/** The profile this bundle was built with (VITE_DAIMON_PROFILE). */
export const PRODUCT_PROFILE: ProductProfile = resolveProductProfile(
  import.meta.env.VITE_DAIMON_PROFILE as string | undefined,
);

export function enabledSurfaces(
  profile: ProductProfile = PRODUCT_PROFILE,
): ReadonlySet<ShellView> {
  return ENABLED[profile];
}

export function isSurfaceEnabled(
  view: ShellView,
  profile: ProductProfile = PRODUCT_PROFILE,
): boolean {
  return ENABLED[profile].has(view);
}

/** Coerce any view to an enabled one; disabled views fall back to `chat`. */
export function guardView(
  view: ShellView,
  profile: ProductProfile = PRODUCT_PROFILE,
): ShellView {
  return isSurfaceEnabled(view, profile) ? view : "chat";
}

/**
 * Pick the initial view from ordered candidates (deep link, then persisted),
 * ignoring disabled/unknown values. Pure so the routing guard is testable
 * without a DOM.
 */
export function pickInitialView(
  candidates: ReadonlyArray<string | null | undefined>,
  profile: ProductProfile = PRODUCT_PROFILE,
): ShellView {
  for (const candidate of candidates) {
    if (candidate && isSurfaceEnabled(candidate as ShellView, profile)) {
      return candidate as ShellView;
    }
  }
  return "chat";
}

export const PROFILE_SURFACE_COUNT: Record<ProductProfile, number> = {
  workbench: PROFILE_SURFACES.workbench.length,
  full: PROFILE_SURFACES.full.length,
};
