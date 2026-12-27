// Copia xterm.js (la terminal de código abierto del escritorio, MIT) dentro de la app del teléfono.
//
// El teléfono puede estar sin internet y hablando sólo con la PC: la terminal no se baja de un CDN,
// va adentro de la app. La fuente sigue siendo el paquete de npm (la misma versión que el escritorio):
// este script lo lee y escribe `src/code/terminal/xtermAssets.generated.ts`, que no se versiona. Corre
// solo al instalar (`postinstall`) y antes de compilar (`scripts/android-release.sh`).
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "package.json"));
const read = (spec) => readFileSync(require.resolve(spec), "utf8");

const xterm = require("@xterm/xterm/package.json");
const fit = require("@xterm/addon-fit/package.json");
const out = join(here, "..", "src", "code", "terminal", "xtermAssets.generated.ts");

const body = `// Generado por scripts/gen-terminal-assets.mjs: no se edita a mano ni se versiona.
// xterm.js ${xterm.version} y @xterm/addon-fit ${fit.version} (licencia MIT).
export const XTERM_VERSION = ${JSON.stringify(xterm.version)};
export const XTERM_JS = ${JSON.stringify(read("@xterm/xterm/lib/xterm.js"))};
export const XTERM_CSS = ${JSON.stringify(read("@xterm/xterm/css/xterm.css"))};
export const XTERM_FIT_JS = ${JSON.stringify(read("@xterm/addon-fit/lib/addon-fit.js"))};
`;

writeFileSync(out, body);
console.log(`xterm.js ${xterm.version} → ${out}`);
