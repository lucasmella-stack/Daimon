import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../app/remote', async (original) => ({
  ...(await original<typeof import('../app/remote')>()),
  daimonKeyHeaders: () => ({ 'X-Daimon-Key': 'prueba' }),
}));
import { listInstalledVoices } from './voicePackStorage';

afterEach(() => vi.unstubAllGlobals());

it('pide las voces con la clave: abierto a la red, el servidor contesta 401 sin ella', async () => {
  const fetchMock = vi.fn(async () => Response.json({ voices: [{ id: 'marvin-piper' }] }));
  vi.stubGlobal('fetch', fetchMock);
  expect(await listInstalledVoices('http://voz.test')).toEqual(['marvin-piper']);
  expect(fetchMock).toHaveBeenCalledWith('http://voz.test/v1/voices', { headers: { 'X-Daimon-Key': 'prueba' } });
});
