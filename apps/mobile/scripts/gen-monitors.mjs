// Genera `src/bots/monitors.ts` desde el shell: qué ojos y carcasas hay, cómo se
// llaman, de qué color se muestran y qué render le toca a cada par. El dueño de
// todo eso es el shell (`apps/shell/src/components/avatar`); se corre cuando ahí
// se agrega un color o un personaje: `node scripts/gen-monitors.mjs`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const avatar = resolve(here, "../../shell/src/components/avatar");
const retro = resolve(here, "../../shell/public/retro");
const eyesTs = readFileSync(resolve(avatar, "eyes.ts"), "utf8");
const shellsTs = readFileSync(resolve(avatar, "shells.ts"), "utf8");

function block(source, name) {
  const match = new RegExp(`export const ${name}\\b[^=]*=\\s*[\\[{]([\\s\\S]*?)[\\]}];`).exec(source);
  if (!match) throw new Error(`no encontré ${name}`);
  return match[1];
}
const ids = (source, name) => [...block(source, name).matchAll(/"([^"]+)"/g)].map((m) => m[1]);

const eyeIds = ids(eyesTs, "EYE_STYLE_IDS");
const shellIds = ids(shellsTs, "SHELL_COLOR_IDS");

const eyeLabels = Object.fromEntries([...block(eyesTs, "EYE_STYLE_LABELS").matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
const eyeColors = Object.fromEntries(
  [...block(eyesTs, "EYE_STYLE_PALETTES").matchAll(/(\w+):\s*\{\s*eye:\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]),
);
const shells = Object.fromEntries(
  [...block(shellsTs, "SHELL_COLORS").matchAll(/"?([\w-]+)"?:\s*\{\s*label:\s*"([^"]+)",\s*swatch:\s*"([^"]+)"/g)].map((m) => [
    m[1],
    { label: m[2], swatch: m[3] },
  ]),
);
for (const id of eyeIds) if (!eyeLabels[id] || !eyeColors[id]) throw new Error(`faltan datos de los ojos ${id}`);
for (const id of shellIds) if (!shells[id]) throw new Error(`faltan datos de la carcasa ${id}`);

const table = eyeIds
  .map((eye) => {
    const rows = shellIds.map((shell) => {
      const file = shell === "crema" ? `logo-${eye}-256.webp` : `logo-${eye}-${shell}-256.webp`;
      if (!existsSync(resolve(retro, file))) throw new Error(`falta el render ${file}`);
      return `    "${shell}": require("../../../shell/public/retro/${file}"),`;
    });
    return `  ${eye}: {\n${rows.join("\n")}\n  },`;
  })
  .join("\n");

const out = `// GENERADO por \`scripts/gen-monitors.mjs\`: no editar a mano.
//
// La cara de cada bot: qué ojos y carcasas hay, y el monitor de frente de cada
// par. Todo sale del shell (\`apps/shell/src/components/avatar\` y sus renders en
// \`public/retro\`); acá sólo se lo nombra, no se copia. Metro necesita cada
// \`require\` escrito entero, por eso la tabla.

export interface EyeStyle {
  id: string;
  label: string;
  /** El color de sus ojos, para mostrarlo al elegir. */
  color: string;
}

export interface ShellColor {
  id: string;
  label: string;
  /** El color como se ve en el render, para la muestra. */
  swatch: string;
}

export const EYE_STYLES: readonly EyeStyle[] = [
${eyeIds.map((id) => `  { id: "${id}", label: "${eyeLabels[id]}", color: "${eyeColors[id]}" },`).join("\n")}
];

export const SHELL_COLORS: readonly ShellColor[] = [
${shellIds.map((id) => `  { id: "${id}", label: "${shells[id].label}", swatch: "${shells[id].swatch}" },`).join("\n")}
];

export const MONITORS: Record<string, Record<string, number>> = {
${table}
};

export const DEFAULT_EYES = "${eyeIds[0]}";
export const DEFAULT_SHELL = "${shellIds[0]}";

/** La imagen de un monitor; un par que esta app no conoce cae al de siempre. */
export function monitorSource(eyeStyle: string, shellColor: string): number {
  const eyes = MONITORS[eyeStyle] ?? MONITORS[DEFAULT_EYES]!;
  return eyes[shellColor] ?? eyes[DEFAULT_SHELL]!;
}
`;
writeFileSync(resolve(here, "../src/bots/monitors.ts"), out);
console.log(`monitors.ts: ${eyeIds.length} ojos × ${shellIds.length} carcasas`);
