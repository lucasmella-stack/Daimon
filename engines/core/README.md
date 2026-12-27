# daimon-core

Agente: loop conversacional, skills, cliente MCP, subagent RPC.

```bash
cd engines/core
uv sync
uv run daimon doctor
uv run daimon chat
```

## Endpoints y auth

Ninguna URL esta clavada en el codigo: todas salen de env, porque el backend se
publica por Tailscale y una URL fija a `localhost` rompe fuera de la LAN.

| Variable | Default | Que hace |
|---|---|---|
| `DAIMON_LLM_URL` | `http://localhost:8000/v1` | Endpoint OpenAI-compat del LLM. |
| `DAIMON_LOCAL_LLM_URL` | `http://localhost:8000/v1` | Endpoint que usa `daimon chat --local`. |
| `DAIMON_LLM_MODEL` | `daimon-x` | Modelo a pedirle al endpoint. |
| `DAIMON_LLM_API_KEY` | *(vacio)* | Si esta, sale como `Authorization: Bearer <key>`. |
| `DAIMON_MEMORY_URL` | `http://localhost:3200` | misMEM (MCP sobre HTTP streamable). |
| `DAIMON_MEMORY_AUTH` | *(vacio)* | Valor CRUDO del header (ej. `Basic <b64>`), no un Bearer. Cae a `DAIMON_MISMEM_AUTH`, que es el que ya exporta `services/host`. |

`daimon doctor` manda el mismo auth que el runtime; si no, un endpoint sano detras
de auth se reportaria como FAIL por un 401.

## Context window

El REPL compacta automaticamente el contexto largo en memoria antes de llamar al LLM.

| Variable | Default | Que hace |
|---|---:|---|
| `DAIMON_CONTEXT_MAX_CHARS` | `32000` | Presupuesto aproximado de caracteres; `0` desactiva la compactacion. |
| `DAIMON_CONTEXT_KEEP_TURNS` | `8` | Cantidad de turnos recientes completos que siempre se preservan. |
| `DAIMON_CONTEXT_SUMMARY_CHARS` | `4000` | Tamano maximo del resumen sintetico del contexto viejo. |
