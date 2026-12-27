# llama.cpp — Reference manual you have studied and remember

> `llama-server`, the OpenAI-compatible server of llama.cpp. Verified against `llama-server --help`. Use the flags verbatim.

## Canonical facts (key = value)

- llamacpp.server.binary = llama-server
- llamacpp.host.default = 127.0.0.1
- llamacpp.ctx_size.flag = -c, --ctx-size
- llamacpp.ctx_size.default = 0 (loaded from model)
- llamacpp.gpu_layers.flag = -ngl, --gpu-layers
- llamacpp.gpu_layers.default = auto
- llamacpp.parallel.flag = -np, --parallel
- llamacpp.batch_size.default = 2048
- llamacpp.ubatch_size.default = 512
- llamacpp.temperature.default = 0.80
- llamacpp.timeout.default = 3600
- llamacpp.reasoning_budget.default = -1
- llamacpp.poll.default = 50
- llamacpp.chat.endpoint = /v1/chat/completions
- llamacpp.health.endpoint = /health
- llamacpp.env.prefix = LLAMA_ARG_

## Starting the server

```bash
llama-server -m model.gguf --host 127.0.0.1 --port 8080 -c 16384 -ngl 99
llama-server -hf <user>/<model>:Q4_K_M          # download from Hugging Face and serve
llama-server -m model.gguf --mmproj mmproj.gguf  # vision model with its projector
llama-server -m model.gguf --alias my-model --api-key-file keys.txt
```

- `-m, --model FNAME` is the GGUF file to load. `-hf, --hf-repo <user>/<model>[:quant]` downloads it;
  the quant is optional and defaults to `Q4_K_M`.
- `--host` defaults to `127.0.0.1`; `--port` sets the port. Pass the port explicitly.
- `-a, --alias` sets the model name the API reports and accepts (comma-separated for several).
- `--api-key KEY` or `--api-key-file FNAME` (one key per line) turn on Bearer authentication.
- Most flags can also come from the environment with the `LLAMA_ARG_` prefix: `LLAMA_ARG_CTX_SIZE`,
  `LLAMA_ARG_N_GPU_LAYERS`, `LLAMA_ARG_PORT`, `LLAMA_ARG_MODEL`. The API key uses `LLAMA_API_KEY`.

## Context, slots and batches

- `-c, --ctx-size N` is the size of the prompt context. The default `0` means "loaded from the model".
- `-np, --parallel N` is the number of server slots (default `-1` = auto). The context is shared out
  between the slots: `--ctx-size 262144 --parallel 8` gives each slot a window of 32768 tokens.
- `-b, --batch-size` is the logical maximum batch (default `2048`); `-ub, --ubatch-size` is the
  physical maximum batch (default `512`).
- `-n, --predict` caps the tokens generated (default `-1` = infinity).
- `--cache-reuse N` sets the minimum chunk size to reuse from the cache via KV shifting (default `0`).
- `--slot-save-path PATH` enables saving and restoring a slot's KV cache (disabled by default).
- `-cb, --cont-batching` (continuous batching) is enabled by default.

## GPU and CPU

- `-ngl, --gpu-layers N` is the maximum number of layers kept in VRAM: an exact number, `auto` or
  `all`. The default is `auto`.
- `-ncmoe, --n-cpu-moe N` keeps the Mixture of Experts weights of the first N layers in the CPU; it
  is how a MoE model larger than the VRAM still runs mostly on the GPU.
- `-t, --threads N` is the number of CPU threads for generation; `-tb, --threads-batch` is for
  batch and prompt processing.
- `-fa, --flash-attn [on|off|auto]` sets Flash Attention (default `auto`).
- `--poll <0...100>` is the polling level used to wait for work (default `50`, `0` = no polling).
  Two servers on the same CPU at `50` starve each other; `--poll 0` avoids the busy wait.
- `--prio N` sets the priority: low(-1), normal(0), medium(1), high(2), realtime(3). Default `0`.

## Chat templates and thinking

- `--jinja` (enabled by default) uses the Jinja chat template from the model's metadata; tool
  calling depends on it. `--chat-template` sets a custom template.
- `--reasoning-budget N` is the token budget for thinking: `-1` unrestricted (default), `0` ends
  thinking immediately, `N>0` a budget.
- `--reasoning-format` controls where thoughts go: `none` leaves them in `message.content`;
  `deepseek` puts them in `message.reasoning_content`.

## Sampling defaults

`--temp 0.80`, `--top-k 40`, `--top-p 0.95`, `--min-p 0.05`. A request can override them per call.

## Speculative decoding

- `--spec-type` takes a comma-separated list: `none`, `draft-simple`, `draft-mtp`, `ngram-simple`,
  `ngram-map-k`, `ngram-mod`, `ngram-cache` and others. The default is `none`.
- `-md, --model-draft FNAME` is the draft model for speculative decoding.

## Router mode (several models behind one server)

- `--models-preset PATH` points to an INI file with model presets; `--models-dir PATH` to a directory.
- `--models-max N` is how many models may be loaded at once (default `4`, `0` = unlimited).
- The request's `model` field chooses which preset answers.

## HTTP endpoints

```bash
curl http://127.0.0.1:8080/health                 # 200 with {"status":"ok"} once the model is loaded
curl http://127.0.0.1:8080/v1/models
curl http://127.0.0.1:8080/props                  # model path and default generation settings
curl http://127.0.0.1:8080/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"my-model","messages":[{"role":"user","content":"Hi"}],"max_tokens":200}'
```

- `/slots` (slot monitoring) is enabled by default; `--no-slots` hides it.
- `/metrics` (Prometheus) is disabled by default; `--metrics` enables it.
- `--props` allows changing global properties via `POST /props` (disabled by default).
- While the model is still loading, requests answer `503`; wait for `/health` to return 200.
- `-to, --timeout N` is the server read/write timeout in seconds (default `3600`).
- `--embedding` restricts the server to embeddings; use it only with a dedicated embedding model.
