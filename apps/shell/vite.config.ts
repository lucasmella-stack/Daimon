import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react-swc";
import { loadEnv, type Plugin } from "vite";
import { defineConfig, configDefaults } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";

import { leakedSecrets } from "./leakedSecrets";

/**
 * Corta la compilación si una clave del `.env` quedó dentro del JavaScript: lo que se reparte lo
 * puede leer cualquiera. Dice el nombre de la variable, nunca su valor.
 */
function noSecretsInBundle(env: Record<string, string>): Plugin {
  return {
    name: "daimon-no-secrets-in-bundle",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const [file, output] of Object.entries(bundle)) {
        const code = output.type === "chunk" ? output.code : typeof output.source === "string" ? output.source : "";
        const leaked = leakedSecrets(env, code);
        if (leaked.length > 0) this.error(`${leaked.join(", ")} quedó escrita en ${file}: no puede ir en la app.`);
      }
    },
  };
}

function localServiceProxy(hostTarget: string) {
  return {
  // Voice server (XTTS/Piper). /v1/tts y /v1/health van a :7869 antes que el
  // catch-all /v1 -> host-rs (que no tiene /v1/health).
  "/v1/tts": "http://127.0.0.1:7869",
  "/v1/health": "http://127.0.0.1:7869",
  "/v1": hostTarget,
  // Auth (register/login/GitHub device-flow): vive en host-rs como todo lo
  // demás. Sin esto, `tauri dev` (UI servida por Vite) no podía autenticar.
  "/api": hostTarget,
  "/health": hostTarget,
  "/ws": { target: hostTarget.replace(/^http/, "ws"), ws: true },
  "/inference": "http://127.0.0.1:8001",
  "/load": "http://127.0.0.1:8001",
  };
}

const laterSurfaceChunkGlobs = [
  "**/AutomationsPanel-*.js",
  "**/CustomizePanel-*.js",
  "**/HarbandSoonView-*.js",
  "**/HousePanel-*.js",
  "**/RadarPanel-*.js",
  "**/RouterPanel-*.js",
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const fullProfile = env.VITE_DAIMON_PROFILE?.trim().toLowerCase() === "full";
  const hostTarget = env.VITE_DAIMON_HOST_PROXY?.trim() || "http://127.0.0.1:8180";
  const serviceProxy = localServiceProxy(hostTarget);
  // Sólo esta máquina: el motor atiende sin clave a lo que llega de acá, y todo lo que se reenvía llega de acá.
  // Abierta a la red, un vecino podía correr comandos. Detrás de un proxy propio, DAIMON_SHELL_HOST dice dónde.
  const listenHost = env.DAIMON_SHELL_HOST?.trim() || "127.0.0.1";
  const manifestShortcuts = [
    {
      name: "Chat",
      short_name: "Chat",
      description: "Abrir Daimon en modo chat.",
      url: "/?view=chat",
      icons: [{ src: "/icons/daimon-icon-192.png", sizes: "192x192" }],
    },
    {
      name: "Llamar a Daimon",
      short_name: "Llamar",
      description: "Abrir el chat, mostrar la esfera y empezar a escuchar.",
      url: "/?view=chat&summon=voice",
      icons: [{ src: "/icons/daimon-icon-192.png", sizes: "192x192" }],
    },
    {
      name: "IDE",
      short_name: "IDE",
      description: "Abrir el espacio de trabajo de código.",
      url: "/?view=editor",
      icons: [{ src: "/icons/daimon-icon-192.png", sizes: "192x192" }],
    },
  ];
  if (fullProfile) {
    manifestShortcuts.push({
      name: "Router",
      short_name: "Router",
      description: "Abrir el router de modelos y herramientas.",
      url: "/?view=router",
      icons: [{ src: "/icons/daimon-icon-192.png", sizes: "192x192" }],
    });
  }

  return {
  plugins: [
    react(),
    noSecretsInBundle(env),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: null,
      // Manifest icons remain regular public assets. Keeping the large source
      // PNGs out of Workbox precache avoids making app updates download more
      // than 100 MB before the shell can start.
      includeAssets: ["retro/favicon.png"],
      manifest: {
        id: "/",
        name: "Daimon",
        short_name: "Daimon",
        description: "Daimon — escritorio local con chat, IDE, voz y ruteo de modelos.",
        lang: "es",
        start_url: "/?source=pwa",
        scope: "/",
        display_override: ["window-controls-overlay", "standalone", "minimal-ui"],
        display: "standalone",
        orientation: "any",
        background_color: "#111216",
        theme_color: "#111216",
        categories: ["productivity", "developer", "utilities"],
        prefer_related_applications: false,
        launch_handler: {
          client_mode: "navigate-existing",
        },
        icons: [
          {
            src: "/icons/daimon-icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/daimon-icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/daimon-maskable-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "maskable",
          },
          {
            src: "/icons/daimon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        shortcuts: manifestShortcuts,
      },
      workbox: {
        // Take control immediately so a new build replaces the cached app-shell
        // on the next load instead of waiting for every window to close.
        skipWaiting: true,
        clientsClaim: true,
        // Drop precaches from prior builds so a rebuild never serves a stale
        // index that points at chunk hashes the new build no longer ships
        // (which renders as a blank screen).
        cleanupOutdatedCaches: true,
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        globIgnores: [
          "**/icons/*.png",
          ...(fullProfile ? [] : laterSurfaceChunkGlobs),
        ],
        navigateFallbackDenylist: [/^\/v1\//, /^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              url.origin === self.location.origin &&
              url.pathname.startsWith("/bubbles/"),
            handler: "CacheFirst",
            options: {
              cacheName: "daimon-bubbles",
              expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: ({ url }) =>
              url.origin === self.location.origin &&
              url.pathname.startsWith("/voice-packs/"),
            handler: "CacheFirst",
            options: {
              cacheName: "daimon-voice-packs",
              expiration: { maxEntries: 16, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  // La interfaz y el motor comparten origen: lo que se pide acá se reenvía a los servicios de esta máquina.
  server: { port: 5173, host: listenHost, proxy: serviceProxy },
  preview: { port: 5173, host: listenHost, proxy: serviceProxy },
  // Playwright specs live in e2e/ and use @playwright/test, not Vitest.
  test: {
    // La suite corre SIEMPRE sobre el perfil de lanzamiento, sin importar el
    // VITE_DAIMON_PROFILE del .env.local de cada máquina: los tests fijan el
    // contrato de workbench (qué superficies se ocultan) y un dev con `full`
    // en su entorno no tiene por qué verlos fallar.
    env: { VITE_DAIMON_PROFILE: "workbench" },
    // index.css y minimal-identity.css entran como texto (`?raw`) en los tests que
    // atan temas y sombra del logo al CSS: sin esto Vitest devuelve vacío todo .css.
    css: { include: [/index\.css/, /minimal-identity\.css/] },
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
  };
});
