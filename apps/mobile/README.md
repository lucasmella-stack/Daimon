# @daimon/mobile

Daimon en el teléfono, hecho con Expo (React Native): la charla con Daimon, los bots, los proyectos
y las sesiones de Código (con la caja del editor y sus paneles: resumen, terminal real, cambios,
navegador, carpeta y git). Cómo se conecta con la PC está en
[ARCHITECTURE](../../docs/ARCHITECTURE.md).

## Verla en esta máquina

Con Daimon levantado (`scripts/daimon up`):

```bash
pnpm --filter @daimon/mobile web
```

Abre la app en el navegador (`http://localhost:8081`); conviene verla a ancho de
teléfono. Lo que la app pide a `/v1/...` lo reenvía Metro al host de esta máquina
(`metro.config.js`), así que muestra los bots reales. Otro host:
`DAIMON_HOST_PROXY=http://127.0.0.1:8092 pnpm --filter @daimon/mobile web`.

## Compilarla para Android

La app de verdad (no Expo Go) se compila en esta máquina con el SDK oficial de Android en
`~/Android/Sdk` (plataforma, build-tools y NDK que pide React Native) y Java 17 o 21:

```bash
pnpm --filter @daimon/mobile android:release            # deja un APK por procesador en build/
apps/mobile/scripts/android-release.sh --install        # además la instala por USB (adb)
```

- Sale un APK por procesador: `daimon-<versión>-arm64-v8a.apk` (casi cualquier teléfono de hoy) y
  `…-armeabi-v7a.apk` (los viejos). Con `DAIMON_ANDROID_ABIS=arm64-v8a` se compila uno solo, más rápido.
- `android/` no se versiona: el script la genera desde cero con `expo prebuild --clean`. Lo nativo
  se configura en `app.json` y en `plugins/`, nunca a mano en `android/`.
- La firma sale de `~/.config/daimon/android/signing.properties` (clave en el mismo lugar). **Sin
  esa clave no se puede actualizar la app instalada**: hay que guardarla con los respaldos. Sin el
  archivo el script falla, no firma con la clave de depuración.
- Gradle corre sin demonio, con dos hilos, `nice` y tope de 8 GB, y pide 6 GB libres para arrancar.
- Al final verifica el APK: que sea de esta compilación y que lo firme la clave de Daimon.
- El teléfono habla con la PC por `http` en la red de casa: por eso `usesCleartextTraffic`.

## Usarla sin cable

El teléfono llega a la PC por la puerta del teléfono del host (`services/host/daimon_host/phone/`),
y la dirección la toma del QR al emparejar: la app no tiene ninguna escrita. En la red de casa habla
directo; afuera hay dos caminos.

### Por el relevo

Con `DAIMON_RELAY_URL=wss://<servidor>/v1/relay/pc` en `services/host/.env`, la PC sale sola a un
servidor intermedio y el QR lleva además esa dirección y la llave pública de la PC. El teléfono prueba
primero la casa y, si no llega, manda por el relevo cada pedido cifrado: el servidor no puede leerlo
(`src/relay/`, `services/host-rs/crates/daimon-relay*`; diseño en «daimon-sin-pc»).
Un teléfono emparejado antes de prenderlo tiene que escanear el QR de nuevo. Lo que es una página entera
de la PC (misMEM y el escritorio de un bot) no viaja por ahí: se abre sólo en casa.

### Por Tailscale

Anda desde cualquier red, también esas páginas, y el tráfico va cifrado (la puerta es `http`):

- En `services/host/.env`: `DAIMON_PHONE_DOOR=1`, `DAIMON_PHONE_BIND=<IP de Tailscale de la PC>`
  y `DAIMON_PHONE_URL=http://<IP de Tailscale de la PC>:<puerto>` (`DAIMON_PHONE_PORT`, 8190 si no se
  dice). Sin `DAIMON_PHONE_BIND` escucha en todas las redes (`0.0.0.0`): mejor no.
- Abrir el puerto en el firewall sólo para Tailscale:
  `sudo ufw allow in on tailscale0 to any port <puerto> proto tcp`.
- Tailscale prendido en el teléfono (`tailscale status` en la PC lo muestra conectado). Para probar
  que llega: `adb shell curl -s http://<IP de Tailscale>:<puerto>/health` → `{"ok": true, "door": "phone"}`.
- Emparejar con el QR de la PC (tu nombre → Conectar el teléfono; vence a los 10 min). Si
  cambia la dirección hay que volver a emparejar: la app se desempareja sola cuando la puerta le
  contesta 401.

## Cómo está armada

- `app/` — las pantallas (expo-router): `(tabs)/index.tsx` es la charla de Daimon (el panel lleva
  Crear, Proyectos, los bots y Recientes), `chat/[thread].tsx` la charla con un bot (el hilo `daimon`
  es Mr. Bot Boss, el que crea los bots), `codigo/[session].tsx` una sesión de Código, `codigo/nueva.tsx` la sesión nueva,
  `cerebro/[seccion].tsx` cada sección del Cerebro y `proyectos/` los proyectos documentales.
- `src/bots/` — el estado. El contrato con el host y su cliente viven en
  `@daimon/core`, compartidos con el shell; acá están el proveedor de la lista
  (`BotsProvider`) y la charla de un hilo (`useBotThread`).
- `src/bots/monitors.ts` — la cara de cada bot. Es una tabla generada
  (`node scripts/gen-monitors.mjs`) que nombra los renders del shell; no los copia.
- `src/components/` — las piezas de pantalla: la ficha (`BotSheet`), los Ajustes
  (`SettingsPanel`), la pantalla que entra desde la izquierda (`SlidePanel`), el panel de
  Daimon que se cierra deslizando (`DrawerPanel`) y el
  selector de modelo y esfuerzo (`ModelPicker`).
- `src/code/` — la sesión de Código: sus paneles (`SessionPanes`), la Terminal (`TerminalPane`:
  xterm.js, la del escritorio, en una WebView en el teléfono y un iframe en la vista web, sobre la
  consola real del host) y los avisos al terminar (`CodeActivityProvider`). La copia de xterm la
  genera `scripts/gen-terminal-assets.mjs` en el `postinstall` (no se versiona).
- `src/theme.ts` — colores y letra: la paleta del tema del escritorio (`themePalette` del core). `src/themeBoot.ts` la fija antes de cargar la app (`index.ts`) y `src/settings/useThemeSync.ts` recarga la app cuando el tema cambia.

## Correos propuestos

En el teléfono un correo propuesto se ve y se puede descartar; aprobarlo se hace
desde la compu. Para probar la tarjeta con Enviar en la vista web, en desarrollo:

```bash
DAIMON_APPROVAL_FROM_FILE=1 EXPO_PUBLIC_DAIMON_APPROVAL_DEV=1 pnpm --filter @daimon/mobile web
```

Con `DAIMON_APPROVAL_FROM_FILE=1`, Metro pone la cabecera `x-daimon-approval`
(leída de `approval.key`) sólo en el aprobar de un correo. Sin esa variable nunca
se pone. **Cuidado:** con esto prendido, cualquier proceso de esta máquina que
llegue al puerto de Metro puede aprobar un correo. Usarlo sólo en desarrollo.

Quién entra con la clave: sólo un pedido que sale de esta máquina. Un túnel
(ngrok, cloudflared, `expo start --tunnel`) ya no entra, aunque conecte desde
loopback, porque el pedido llega con otro `host` o con cabeceras de reenvío.
Un `ssh -L` hacia esta máquina sí entra: es indistinguible de estar sentado acá,
y lo abre la misma persona. Un proxy propio que reescriba `Host` y quite las
cabeceras de reenvío tampoco se distingue; no lo uses con Metro.

### Metro no abre la API a la red

Metro reenvía `/v1/...` al host de Daimon, y el host no pide clave a quien llega
desde esta máquina. Por eso:

- `pnpm --filter @daimon/mobile web` corre con `expo start --web --localhost`:
  Metro escucha sólo en loopback.
- Aunque Metro escuche en la red local (por ejemplo con `pnpm --filter @daimon/mobile start`,
  que es el que usa Expo Go), `metro.config.js` responde 403 a cualquier `/v1` que no
  sea un pedido local (`esPedidoLocal` en `metro-guard.js`): socket de loopback,
  `host` de esta máquina (`localhost`, `127.0.0.1`, `[::1]` o `*.localhost`) y sin
  cabeceras de reenvío. La API del host no sale de esta máquina ni por la red ni por un túnel.
- Las pruebas de la guarda: `pnpm --filter @daimon/mobile test:metro` (`node --test`).

## Lo que falta

Probarla entera en un teléfono de verdad: la puerta y el emparejamiento por QR ya están; falta
recorrer en el aparato la terminal (deslizar y seleccionar con el dedo), el selector de archivos y
los avisos.
