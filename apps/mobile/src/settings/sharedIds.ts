import { EYE_STYLES, SHELL_COLORS } from "../bots/monitors";

/** Los personajes y carcasas que conoce el teléfono, para validar lo que viene del host. */
export const SHARED_IDS = { eyes: EYE_STYLES.map((style) => style.id), shells: SHELL_COLORS.map((shell) => shell.id) };
