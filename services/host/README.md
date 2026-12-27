# services/host

El host de Python de Daimon (FastAPI, `:8082`): la charla, los agentes de código, los bots, los proyectos, la memoria y
la puerta del móvil. Escucha en `127.0.0.1`; la app le habla a través de `services/host-rs` (`:8180`).

Cómo funciona cada parte está en [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md).

## Correrlo

`scripts/daimon up` lo levanta con todo lo demás. Solo, para desarrollar:

```bash
uv sync --extra workbench --extra dev
```

```bash
uv run python -m daimon_host.server
```

## Probarlo

```bash
uv run pytest -q
```

```bash
uv run ruff check .
```

Algunas pruebas usan programas del sistema (`bwrap` para el encierro de los agentes, Chromium para el navegador) y se
saltean si no están: `pytest -rs` dice cuáles.

## La configuración

Vive en `services/host/.env`, que escribe `scripts/setup-workbench.py` y no se versiona. Cada variable está explicada en
[`.env.example`](.env.example). `DAIMON_API_KEY` es la clave que piden todas las rutas: una nueva no se registra sin
pasar por ella (`tests/test_auth_gates.py` las recorre todas).
