# Contribuir a Daimon

*Issues and pull requests in English are welcome.*

## Sin programar

- **Contá un problema.** Lo más fácil es la llavecita de la app. Si preferís escribirlo acá,
  [abrí un issue](https://github.com/lucasmella-stack/Daimon/issues/new/choose) con qué hiciste, qué esperabas y qué pasó.
  **No pegues claves, correos ni charlas**: los issues son públicos. Lo de seguridad va por [SECURITY.md](SECURITY.md).
- **Probalo donde nosotros no podemos**: Windows 10, una placa AMD o Intel, un micrófono raro. Está en
  [las tareas que piden ayuda](https://github.com/lucasmella-stack/Daimon/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22help%20wanted%22).

## Levantar Daimon para tocarlo

En Linux, o en Windows adentro de WSL. Queda aparte de la app instalada: otra carpeta, otros puertos y otros datos.

Hacen falta [Node 22 o más nuevo](https://nodejs.org), `pnpm` (`npm install -g pnpm`), [Rust](https://rustup.rs),
[uv](https://docs.astral.sh/uv/) y, en Ubuntu o Debian:

```bash
sudo apt install git curl python3 build-essential bubblewrap
```

Bajá el código (si ya hiciste tu *fork*, con su dirección):

```bash
git clone https://github.com/lucasmella-stack/Daimon.git && cd Daimon
```

Preparalo y prendelo. Si falta algo, dice qué y cómo ponerlo:

```bash
DAIMON_INSTALAR_MODELO=0 DAIMON_INSTALAR_ESCRITORIO=0 bash scripts/instalar.sh
```

Y la interfaz, que cambia sola cuando guardás un archivo:

```bash
pnpm dev:shell
```

Se abre en <http://localhost:5173>. Para que te conteste, conectá un modelo en **Cerebro → Modelos**. Después, se apaga con
`scripts/daimon down` y se prende con `scripts/daimon up`.

## Dónde tocar

| Qué | Dónde | Para ver tu cambio |
|---|---|---|
| La interfaz | [`apps/shell`](apps/shell) | guardá |
| La charla, los agentes y los bots | [`services/host`](services/host) | `DAIMON_SERVICES=host scripts/daimon restart` |
| La puerta, que autentica y reenvía | [`services/host-rs`](services/host-rs) | ahí, `cargo build --release`; después `DAIMON_SERVICES=hostrs scripts/daimon restart` |
| El móvil | [`apps/mobile`](apps/mobile) | `pnpm --filter @daimon/mobile web` |
| La ventana de escritorio | [`apps/desktop`](apps/desktop) | [compilala](docs/guides/beta.md#compilarlo) |

Cómo se habla todo eso está en [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Mandar tu cambio

1. Elegí [una tarea para empezar](https://github.com/lucasmella-stack/Daimon/labels/good%20first%20issue) y avisá ahí que la tomás. Si es una
   idea tuya y es más que un arreglo chico, abrí un issue antes y lo conversamos: evita trabajo que no va a entrar.
2. Una rama por cambio (`fix/…`, `feat/…`, `docs/…`) y una PR por tema.
3. Corré lo de [AGENTS.md → Probar](AGENTS.md#probar) sobre lo que tocaste. En la PR corre todo cuando Lucas le da permiso:
   si dice que está esperando, no hiciste nada mal.
4. En la PR contá qué cambia, cómo se prueba y qué no probaste.
5. A `main` sólo se entra por PR. Las revisa y las mergea Lucas; si subís algo después de su visto bueno, lo vuelve a mirar.

Al mandar una PR aceptás que tu aporte se publique bajo la [AGPL-3.0](LICENSE).

## La regla de oro: verde ≠ funciona

Casi todos los problemas graves que tuvo Daimon estaban detrás de un «OK» que mentía: una compilación que no llevaba el
cambio, pruebas que pasaban por un proceso que había quedado abierto, un error tragado. Por eso:

- **Comprobá el resultado, no el comando.** Si compilaste, mirá que el archivo sea nuevo. Si es la interfaz, usala.
- **Rompé el código a propósito** y mirá fallar tu prueba. Una prueba que nunca falló no cuida nada.
- **Recorré todo, no ejemplos.** `test_every_http_route_requires_the_key` revisa todas las rutas: la que agregues también.
- **Que lo correcto sea obligatorio.** Un ayudante que hay que acordarse de usar, alguien no lo usa.
- **Un solo dueño de cada verdad.** Toda copia termina distinta.
- **Nada de `except: pass` ni `.catch(() => undefined)`.** Si puede fallar, se registra.

## Lo que no entra

- Archivos `.bak` o código comentado «por las dudas».
- Un permiso o una dependencia que nada usa.
- Código copiado de otro proyecto sin su licencia en [NOTICE.md](NOTICE.md).
- Claves, datos de personas o capturas con información real, ni siquiera en las pruebas.
