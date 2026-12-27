import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { createDeepSeek } from '@ai-sdk/deepseek';

const deepseek = createDeepSeek({ apiKey: process.env.DEEPSEEK_API_KEY ?? '' });

const context =
  'Esto es Daimon, un asistente local, corriendo en una instancia de prueba desde el navegador. ' +
  'No abras ni lances corridas en la sección Código, no uses terminales, no conectes cuentas ni bots, ' +
  'no edites ni consolides memorias en misMEM, no entres a otra dirección que no sea la de la app, ' +
  'no borres conexiones ni modelos, no compartas pantalla ni pidas micrófono o cámara. ' +
  'No son bugs: lo que sólo existe en la app de escritorio (atajos globales, captura de pantalla, ' +
  'bandeja del sistema), misMEM sin datos y los errores de red de voz local, micrófono o cámara, porque ' +
  'en esta instancia no están conectados.';

export default {
  tests: 'e2e-agente/**/*.e2e.ts',
  targets: [
    {
      name: 'web',
      engine: web({ viewport: { width: 1440, height: 900 } }),
      app: {
        url: 'http://127.0.0.1:5188',
        command: {
          executable: 'pnpm',
          args: ['exec', 'vite', '--host', '127.0.0.1', '--port', '5188', '--strictPort'],
          env: { VITE_HOST_URL: 'http://127.0.0.1:5188', VITE_DAIMON_HOST_PROXY: 'http://127.0.0.1:8190' },
          reuseExisting: true,
          log: '.e2e/logs/app.log',
        },
      },
    },
  ],
  agents: {
    default: { model: deepseek('deepseek-flash'), maxSteps: 40, maxModelCalls: 40, context },
  },
  reporters: ['list'],
} satisfies E2EConfig;
