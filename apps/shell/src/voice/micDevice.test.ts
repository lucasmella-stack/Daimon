import { describe, expect, it } from 'vitest';

import { pickMicDevice } from './micDevice.js';

function device(kind: MediaDeviceKind, label: string, deviceId: string): MediaDeviceInfo {
  return { kind, label, deviceId, groupId: 'g', toJSON: () => ({}) } as MediaDeviceInfo;
}

describe('pickMicDevice', () => {
  it('elige la fuente sin eco de Daimon cuando existe', () => {
    const choice = pickMicDevice([
      device('audioinput', 'Micrófono interno', 'default-mic'),
      device('audioinput', 'Daimon (mic sin eco)', 'aec-src'),
      device('audiooutput', 'Parlantes', 'out'),
    ]);

    expect(choice).toEqual({ deviceId: 'aec-src', echoCancelled: true });
  });

  it('cae al dispositivo por defecto si el módulo no está cargado', () => {
    const choice = pickMicDevice([device('audioinput', 'Micrófono interno', 'default-mic')]);

    expect(choice).toEqual({ deviceId: undefined, echoCancelled: false });
  });

  it('ignora una SALIDA que se llame parecido', () => {
    // El módulo crea también un sink ("Daimon (referencia de eco)"): grabar de
    // ahí sería grabar la propia voz de Daimon, justo lo contrario.
    const choice = pickMicDevice([
      device('audiooutput', 'Daimon (referencia de eco)', 'aec-sink'),
      device('audioinput', 'Micrófono interno', 'default-mic'),
    ]);

    expect(choice.echoCancelled).toBe(false);
  });

  it('no se rompe con etiquetas vacías (sin permiso todavía)', () => {
    const choice = pickMicDevice([device('audioinput', '', 'anon')]);

    expect(choice).toEqual({ deviceId: undefined, echoCancelled: false });
  });
});
