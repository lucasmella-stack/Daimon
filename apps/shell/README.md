# @daimon/shell

La interfaz de Daimon, en React. Es la misma en la app de escritorio, que la lleva adentro, y en el navegador.

## Verla

Con Daimon [levantado para tocarlo](../../CONTRIBUTING.md#levantar-daimon-para-tocarlo):

```bash
pnpm dev:shell
```

Se abre en <http://localhost:5173> y cambia sola al guardar. Lo que pide se reenvía a los servicios de esta máquina
(`vite.config.ts`), así que muestra las charlas y los bots de verdad.

`/?view=chat&summon=voice` abre la charla escuchando. Los atajos de `src/` andan con la ventana enfocada; Alt+Z, Alt+X y
Alt+C los pide la app de escritorio al sistema (`apps/desktop/src-tauri/src/shortcuts.rs`).

## Probarla

```bash
pnpm --filter @daimon/shell lint
```

```bash
pnpm --filter @daimon/shell test
```

`lint` revisa también los tipos. Para correr una carpeta sola: `pnpm --filter @daimon/shell test src/components/chat`.

## Dónde está cada cosa

| | |
|---|---|
| `src/components/` | las pantallas, una carpeta por parte: `chat`, `editor` (Código), `bots`, `settings`, `companion`… |
| `src/components/ui/` | las piezas que usan todas: botones, menús, paneles, avisos |
| `src/hooks/` | el estado y lo que pasa en cada pantalla |
| `src/app/` | lo que habla con el host, y la lógica que no dibuja nada |
| `src/voice/` | el micrófono, la voz y el corte cuando le hablás encima |
| `src/index.css` | los colores de cada tema y la letra |

Lo que comparte con el móvil está en `packages/core`.
