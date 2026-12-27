# AGENTS.md — cómo se trabaja en Daimon

Para personas y agentes de código. El contrato completo es [CONTRIBUTING.md](CONTRIBUTING.md) y cómo funciona por dentro,
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). El agente nativo de Daimon lee este archivo y corta en 6000 caracteres.

## Reglas

- **Verde ≠ funciona.** Se comprueba lo que la persona ve, no sólo la salida de un comando.
- Todo test nuevo se rompe a propósito primero y se lo ve fallar.
- Ningún error se traga: si algo es optativo y falla, se registra.
- Lo que no se probó, se dice en la PR.
- Los textos de la app van en castellano rioplatense, cortos y sin tecnicismos.
- Commits en *conventional commits*, con el síntoma y la causa:
  `fix(voz): hablarle encima no la cortaba — la guardia miraba el estado viejo`.

## Probar

```bash
cd services/host && uv sync --extra workbench --extra dev && uv run pytest -q && uv run ruff check .
pnpm --filter @daimon/shell test && pnpm --filter @daimon/shell typecheck
pnpm --filter @daimon/mobile test && pnpm --filter @daimon/mobile typecheck
cd services/host-rs && cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings && cargo test --workspace
cd services/host && uv run pytest -q --rootdir=../.. ../../tests
```

La app de escritorio lleva la interfaz adentro: después de tocar `apps/shell` hay que volver a compilarla.

## Cuidados

- Nunca imprimir claves ni el contenido de un `.env`: de una variable, sólo el nombre.
- Los servicios escuchan en `127.0.0.1`; el teléfono entra por el relevo cifrado. Ninguna ruta nueva se registra sin pasar por la clave del host.
- Procesos: se cierran por PID, nunca por nombre.
