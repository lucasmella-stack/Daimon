import { defineConfig } from 'vitest/config';

// Stryker corre sólo las pruebas de lo que muta: con toda la suite tarda horas.
export default defineConfig({
  test: {
    env: { VITE_DAIMON_PROFILE: 'workbench' },
    include: [
      'src/voice/transcriptFilters*.test.ts',
      'src/app/chat/streamSegments*.test.ts',
      'src/components/chat/artifacts*.test.ts',
      'src/components/chat/ArtifactCanvas*.test.tsx',
      'src/app/providers/catalog.test.ts',
    ],
  },
});
