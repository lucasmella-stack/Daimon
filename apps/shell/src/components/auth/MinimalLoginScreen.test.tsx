// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import { MinimalLoginScreen } from './MinimalLoginScreen';
import { AuthServerError, type AuthConfig, type GithubDeviceCode, type GithubDevicePollResult } from '../../app/auth';

/**
 * El device-flow de GitHub se colgaba: ponías el código, autorizabas en el
 * navegador, y la app se quedaba en "Reconectando con Daimon…" para siempre.
 *
 * El bucle de poll cazaba TODO con un `catch` pelado y reintentaba a los 5s.
 * Eso está bien para lo pasajero — un celular que pierde la ruta de red
 * mientras mira el navegador —, pero también se tragaba los errores que el
 * host contesta a propósito y que no van a cambiar por reintentar: email sin
 * verificar (400), autorización cancelada (400), token inválido (502), GitHub
 * inalcanzable (503). El usuario se quedaba mirando un cartel de "reconectando"
 * que mentía.
 *
 * La regla que fijan estos tests: si hubo RESPUESTA del servidor es terminal
 * (se corta y se muestra lo que dijo); si no hubo respuesta es de red (se
 * sigue reintentando).
 */

const CONFIG: AuthConfig = {
  baseUrl: 'http://127.0.0.1:8180',
  serverEnabled: true,
  required: true,
  githubEnabled: true,
};

const DEVICE: GithubDeviceCode = {
  deviceCode: 'dev-code-123',
  userCode: 'ABCD-1234',
  verificationUri: 'https://github.com/login/device',
  expiresIn: 900,
  interval: 5,
};

function renderScreen(onPollGithub: (deviceCode: string) => Promise<GithubDevicePollResult>) {
  return render(
    <MinimalLoginScreen
      config={CONFIG}
      error={null}
      checking={false}
      onSignIn={async () => {}}
      onSignUp={async () => {}}
      onStartGithub={async () => DEVICE}
      onPollGithub={onPollGithub}
      onContinueLocal={() => {}}
      onClearError={() => {}}
    />,
  );
}

/** Arranca el device-flow y deja el bucle de poll corriendo. */
async function empezarGithub() {
  const boton = screen.getByRole('button', { name: /GitHub/i });
  await act(async () => {
    boton.click();
  });
}

/** Corre los timers del bucle hasta que se agoten los reintentos previstos. */
async function avanzar(segundos: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(segundos * 1000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('MinimalLoginScreen: el poll de GitHub distingue lo terminal de lo pasajero', () => {
  it('corta y muestra el motivo cuando el host contesta un error', async () => {
    const motivo = 'GitHub debe exponer un email verificado para crear tu cuenta Daimon.';
    const onPollGithub = vi.fn(async () => {
      throw new AuthServerError(motivo, 400);
    });

    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(30);

    expect(screen.getByText(motivo)).toBeTruthy();
    // Un error terminal se pregunta UNA vez: reintentarlo no lo cambia.
    expect(onPollGithub).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Reconectando/i)).toBeNull();
  });

  it('sigue reintentando cuando la red se cae y no hay respuesta del servidor', async () => {
    const onPollGithub = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });

    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(30);

    // Sin respuesta del servidor no se puede concluir nada: se reintenta.
    expect(onPollGithub.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByText(/Reconectando/i)).toBeTruthy();
  });
});

/**
 * LA causa raíz del cuelgue: el bucle no llegaba a preguntar NUNCA.
 *
 * El efecto listaba `onClearError` y `onPollGithub` como dependencias, y
 * `useAuthSession` devolvía `clearError: () => setError(null)` sin memoizar —
 * identidad nueva en cada render. Cada render desmontaba el efecto, el
 * `clearTimeout` mataba el temporizador de 5s antes de que disparara, y se
 * rearmaba de cero. En el log del host quedó la huella: 5 inicios de
 * device-flow y CERO polls.
 *
 * El bucle no puede depender de que quien lo usa memoice bien sus callbacks:
 * mientras el código de dispositivo sea el mismo, tiene que seguir preguntando.
 */
describe('MinimalLoginScreen: el bucle sobrevive a los re-renders', () => {
  it('sigue preguntando aunque las callbacks cambien de identidad en cada render', async () => {
    const onPollGithub = vi.fn(async () => ({ status: 'pending', retryAfter: 5 }) as const);

    const { rerender } = render(
      <MinimalLoginScreen
        config={CONFIG}
        error={null}
        checking={false}
        onSignIn={async () => {}}
        onSignUp={async () => {}}
        onStartGithub={async () => DEVICE}
        onPollGithub={onPollGithub}
        onContinueLocal={() => {}}
        onClearError={() => {}}
      />,
    );
    await empezarGithub();

    // Un render por segundo con callbacks NUEVAS, como en la app real.
    for (let i = 0; i < 12; i += 1) {
      rerender(
        <MinimalLoginScreen
          config={CONFIG}
          error={null}
          checking={false}
          onSignIn={async () => {}}
          onSignUp={async () => {}}
          onStartGithub={async () => DEVICE}
          onPollGithub={onPollGithub}
          onContinueLocal={() => {}}
          onClearError={() => {}}
        />,
      );
      await avanzar(1);
    }

    expect(onPollGithub).toHaveBeenCalled();
  });
});


/**
 * El 5/10/2026 el código "no funcionaba": la app abría el navegador, quedaba
 * tapada, y WebKit le congelaba los temporizadores. En el log del host: tres
 * polls y después nada, de ningún tipo. Al volver nadie preguntaba enseguida.
 */
describe('MinimalLoginScreen: el poll retoma cuando volvés a la ventana', () => {
  const PENDIENTE = { status: 'pending', retryAfter: 5 } as const;

  /** El reloj avanza pero los temporizadores no corren: la ventana estuvo congelada. */
  function congelar(segundos: number) {
    vi.setSystemTime(Date.now() + segundos * 1000);
  }

  async function volver(evento: 'focus' | 'visibilitychange' = 'focus') {
    await act(async () => {
      (evento === 'focus' ? window : document).dispatchEvent(new Event(evento));
      await Promise.resolve();
    });
  }

  it('al volver pregunta enseguida, sin esperar al temporizador congelado', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();

    congelar(60);
    await volver();
    expect(onPollGithub).toHaveBeenCalledTimes(1);

    congelar(60);
    await volver('visibilitychange');
    expect(onPollGithub).toHaveBeenCalledTimes(2);
  });

  // GitHub contesta `slow_down` y alarga el intervalo si se le pregunta antes de tiempo.
  it('volver enseguida no pregunta antes del intervalo que pidió GitHub', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(5);
    expect(onPollGithub).toHaveBeenCalledTimes(1);

    await avanzar(1);
    await volver();
    expect(onPollGithub).toHaveBeenCalledTimes(1);

    await avanzar(4);
    expect(onPollGithub).toHaveBeenCalledTimes(2);
  });

  it('con una pregunta en vuelo, volver no manda otra', async () => {
    const onPollGithub = vi.fn(() => new Promise<GithubDevicePollResult>(() => {}));
    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(5);

    congelar(60);
    await volver();
    await volver('visibilitychange');

    expect(onPollGithub).toHaveBeenCalledTimes(1);
  });

  it('con la ventana todavía oculta no pregunta', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    congelar(60);
    await volver('visibilitychange');

    expect(onPollGithub).not.toHaveBeenCalled();
    visibility.mockRestore();
  });

  it('"Ya autoricé" pregunta en el momento', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();

    congelar(20);
    await act(async () => {
      screen.getByRole('button', { name: 'Ya autoricé' }).click();
      await Promise.resolve();
    });

    expect(onPollGithub).toHaveBeenCalledTimes(1);
  });

  // El 5/10 Lucas tocó "Ya autoricé" y la pantalla no cambió en nada: parecía colgada.
  it('"Ya autoricé" dice que está comprobando, aunque todavía no pueda preguntar', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(5);
    expect(onPollGithub).toHaveBeenCalledTimes(1);

    // A 1 s de la última pregunta GitHub no deja preguntar de nuevo, pero el botón igual responde.
    await avanzar(1);
    await act(async () => {
      screen.getByRole('button', { name: 'Ya autoricé' }).click();
    });
    expect(onPollGithub).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Comprobando con GitHub…')).toBeTruthy();

    // Y si GitHub todavía no lo ve, lo dice en vez de quedarse mudo.
    await avanzar(4);
    expect(onPollGithub).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/GitHub todavía no lo confirma/)).toBeTruthy();
  });

  it('sin tocar el botón, una espera normal no reta a nadie', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => PENDIENTE);
    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(11);

    expect(onPollGithub).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/todavía no lo confirma/)).toBeNull();
  });

  it('al cerrar el flujo deja de escuchar la ventana', async () => {
    const onPollGithub = vi.fn(async (): Promise<GithubDevicePollResult> => {
      throw new AuthServerError('Autorización de GitHub cancelada.', 400);
    });
    renderScreen(onPollGithub);
    await empezarGithub();
    await avanzar(5);
    expect(onPollGithub).toHaveBeenCalledTimes(1);

    congelar(60);
    await volver();

    expect(onPollGithub).toHaveBeenCalledTimes(1);
  });
});

describe('MinimalLoginScreen: la cuenta es opcional en la propia PC', () => {
  const show = (config: Partial<AuthConfig>) => render(
    <MinimalLoginScreen
      config={{ ...CONFIG, ...config }}
      error={null}
      checking={false}
      onSignIn={async () => {}}
      onSignUp={async () => {}}
      onStartGithub={async () => DEVICE}
      onPollGithub={async () => ({ status: 'pending' }) as GithubDevicePollResult}
      onContinueLocal={() => {}}
      onClearError={() => {}}
    />,
  );

  it.each([['http://127.0.0.1:18180', true], ['http://localhost:8180', true], ['', true], ['http://100.64.0.7:8180', false], ['https://127.0.0.1.otro.com', false]])(
    'con el host en «%s», entrar sin cuenta: %s', (baseUrl, offered) => {
      show({ baseUrl, serverEnabled: baseUrl.length > 0 });
      expect(screen.queryByRole('button', { name: 'Continuar sin cuenta' }) !== null).toBe(offered);
    },
  );

  it.each([false, null])('si GitHub no está configurado (%s), no se lo nombra', (githubEnabled) => {
    show({ githubEnabled });
    expect(screen.queryByText(/GitHub/)).toBeNull();
  });
});
