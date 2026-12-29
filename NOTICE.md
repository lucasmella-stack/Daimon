# NOTICE

Daimon es Copyright (c) 2026 Lucas Mella y se distribuye bajo la [AGPL-3.0](LICENSE).

Incluye código portado, adaptado o inspirado en los siguientes proyectos open source. Se conservan sus avisos de copyright y licencia.

## Hermes Agent (Nous Research)

- **Repo**: https://github.com/NousResearch/hermes-agent
- **Licencia**: MIT
- **Uso en Daimon**: cherry-pick de módulos puntuales (loop conversacional, sistema de skills `agentskills.io`, patrón de servidor MCP, compresión de conversación) portados a `engines/core/daimon_core/`, y adaptación del sandbox de tools y del loop de tool-calling a `services/host/daimon_host/agents/` para el equipo de código. No usamos: gateways de mensajería, voz, Honcho, terminal backends remotos.
- **Atribución específica por archivo**: cada archivo portado lleva un header `# Adapted from hermes-agent (MIT) — original: agent/<path>.py`.

Copyright (c) Nous Research and Hermes Agent contributors.

## Aider (Aider AI)

- **Repo**: https://github.com/Aider-AI/aider
- **Licencia**: Apache-2.0
- **Uso en Daimon**: adaptación de piezas puntuales del agente de código del host (`services/host/daimon_host/agents/`): la coincidencia con otra sangría pareja y el fragmento más parecido que se le devuelve al modelo cuando una edición no coincide (`aider/coders/editblock_coder.py`), y la idea del mapa del repo (`aider/repomap.py`: el grafo de referencias, sus pesos y el presupuesto por búsqueda binaria), reescrita sin tree-sitter ni networkx. No usamos: su CLI, sus formatos de edición ni git.
- **Atribución específica por archivo**: cada archivo adaptado lleva un header `# ... de Aider (Apache-2.0) — original: <ruta>`.

Copyright (c) Aider AI and Aider contributors.

## ZeroClaw (zeroclaw-labs)

- **Repo**: https://github.com/zeroclaw-labs/zeroclaw
- **Licencia**: MIT o Apache-2.0 (dual)
- **Uso en Daimon**: adaptación de conceptos puntuales al workspace Rust `services/host-rs/crates/`. Concretamente: el matching keyword/pattern del classifier (`crates/zeroclaw-runtime/src/agent/classifier.rs`) reinterpretado para el router de trie binario, y el patrón de ejecución determinística de SOPs (`SopExecutionMode::Deterministic`, `crates/zeroclaw-runtime/src/sop/`). No usamos: canales de mensajería, hardware/GPIO, seguridad/sandboxing, ni el runtime de agente.
- **Atribución específica por archivo**: cada archivo adaptado lleva un header `// Adapted from zeroclaw (MIT/Apache-2.0) — concept from crates/zeroclaw-runtime/src/<path>.rs`.

Copyright (c) zeroclaw-labs and ZeroClaw contributors.

## Cline (Cline Bot Inc.)

- **Repo**: https://github.com/cline/cline
- **Licencia**: Apache-2.0
- **Uso en Daimon**: adaptación a Python de piezas puntuales del SDK para el agente de código del host (`services/host/daimon_host/agents/`): la detección de llamadas repetidas y de errores seguidos, y el patrón que reconoce una llamada a herramienta escrita como texto. No usamos: la extensión de VS Code, su runtime de agentes, MCP ni el navegador.
- **Atribución específica por archivo**: cada archivo adaptado lleva un header `# Adapted from Cline (Apache-2.0) — original: <ruta>`.

Copyright (c) Cline Bot Inc. and Cline contributors.

## Bible Strong Avatar Lab (Stéphane Montlouis-Calixte)

- **Repo**: https://github.com/smontlouis/bible-strong-avatar-lab
- **Licencia**: AGPL-3.0
- **Uso en Daimon**: sólo la idea, sin código ni datos. De ahí viene el planteo de los ojos del monitor (`apps/shell/src/components/avatar/`): cada estilo es una forma base de dos píldoras y cada expresión, un delta que se le suma; también el parpadeo, que baja la altura. Los estilos Daimon, Marvin y Ada se inspiran en Freddy, Strobi y Nova. La implementación, la carcasa, la proyección sobre el vidrio y todos los valores son propios, así que no aplica la AGPL.

## Lobe Icons (LobeHub)

- **Repo**: https://github.com/lobehub/lobe-icons (paquete `@lobehub/icons-static-svg` 1.95.1)
- **Licencia**: MIT
- **Uso en Daimon**: los logos de los proveedores de modelos y de los CLIs por suscripción de Cerebro → Modelos, copiados sin cambios a `apps/shell/public/providers/` (DeepSeek, Zhipu, Xiaomi MiMo, Qwen, OpenAI, Gemini, OpenRouter, Mistral, Groq, xAI, Together, Fireworks, Cerebras, Kimi, NVIDIA, SiliconCloud, Hugging Face, DeepInfra, Claude Code, Codex, opencode) y de los motores de Cerebro → Modelos (Coqui, para XTTS). Las marcas son de sus dueños; se usan sólo para identificar a cada proveedor.

Copyright (c) LobeHub.

## Simple Icons

- **Repo**: https://github.com/simple-icons/simple-icons
- **Licencia**: CC0-1.0
- **Uso en Daimon**: los logos de Linux, Android y Apple de los botones de descarga del README (`docs/images/bajar-*.svg`), sin cambios. Las marcas son de sus dueños; se usan sólo para decir para qué sistema es cada descarga.

## Craft Anything (ArtCraft)

- **Repo**: https://github.com/storytold/craft-anything
- **Licencia**: MIT o Apache-2.0 (dual)
- **Uso en Daimon**: adaptación conceptual y de contrato a Python para el framework Hablationx (`services/host/daimon_host/hablationx/`): el registro de evidencia con id SHA-256 del JSON canónico, confianza, autoridad y limitaciones (`evidence.py`, original en `crates/evidence/src/`), y el patrón de aprobación allow/ask/refuse por tipo de acción con preguntas en tarjeta (`policy.py`, original en `core_action_approve` del agente). No se usa su motor Rust de ingeniería inversa ni sus 320 herramientas.
- **Atribución específica por archivo**: `evidence.py` y `policy.py` llevan el header con el origen y la licencia.

Copyright (c) 2026 ArtCraft Team and the Craft Anything contributors.

## localOllamaRAG / MonkeyGrab (iDiagoValeta)

- **Repo**: https://github.com/iDiagoValeta/localOllamaRAG
- **Licencia**: MIT
- **Uso en Daimon**: es el motor de RAG documental de Proyectos. No se copia código: `daimon up` lanza su servicio headless desde `DAIMON_MONKEYGRAB_ROOT` y el host lo consume por HTTP (`services/host/daimon_host/monkeygrab_rag.py`). El perfil `standard` corre su `main` y el `lite`, su rama `rag-lite` (`DAIMON_MONKEYGRAB_LITE_ROOT`). Los commits probados están en `services/host/monkeygrab.pin` y `services/host/monkeygrab-lite.pin`.
- **Modelos que arrastra**: `google/embeddinggemma-2` (en CPU, servido por llama.cpp), `BAAI/bge-reranker-v2-m3`, MinerU.

Copyright (c) Ignacio Diago Valeta.

## Google Workspace MCP (Taylor Wilsdon)

- **Repo**: https://github.com/taylorwilsdon/google_workspace_mcp
- **Licencia**: MIT
- **Commit de origen**: `395d881`
- **Uso en Daimon**: adaptación a `services/host/daimon_host/mail/gmail_text.py` de cuatro piezas de `gmail/gmail_helpers.py` (decodificar el cuerpo según su charset, pasar el HTML a texto conservando los saltos de bloque, y armar In-Reply-To y References), sin sus dependencias. El cliente de Gmail (`gmail.py`) está escrito de cero sobre httpx.
- **Atribución específica por archivo**: `gmail_text.py` lleva un header `# Adaptado de google_workspace_mcp (MIT, Taylor Wilsdon) — original: gmail/gmail_helpers.py`.

Copyright (c) 2025 Taylor Wilsdon.

## bencho.dev

- **Autor**: Lorenzo Cabra, © 2026
- **Licencia**: MIT
- **Uso en Daimon**: varios componentes de `apps/shell` (el menú, la barra que se pliega, la tecla, los ticks de progreso)
  parten de su diseño; cada archivo lo dice en su cabecera.

## La voz de Daimon (`voice-packs/marvin-piper/`)

- **Qué es**: un modelo de [Piper](https://github.com/OHF-Voice/piper1-gpl) entrenado por Lucas Mella.
- **Con qué se entrenó**: con audio sintetizado por XTTS-v2, de Coqui, cuya licencia
  ([Coqui Public Model License](https://huggingface.co/coqui/XTTS-v2/blob/main/LICENSE.txt)) limita el modelo **y lo que produce** a usos no comerciales.
- **Por eso no va bajo la AGPL**: esta voz se comparte sólo para **uso no comercial**. Quien quiera un uso comercial de
  Daimon tiene que cambiarla por otra (Cerebro → Modelos → Voz).

## Piper

- **Repo**: https://github.com/OHF-Voice/piper1-gpl
- **Licencia**: GPL-3.0
- **Uso**: es el motor de la voz. No se copia código: se instala como paquete (`piper-tts`) y corre en su propio proceso.
  Las otras voces de Piper se bajan de su catálogo, cada una con su licencia.

## Lo que traen adentro los instaladores

- **Python** (PSF-2.0): cada biblioteca lleva su licencia en su carpeta de `site-packages`.
- **[whisper.cpp](https://github.com/ggml-org/whisper.cpp) y ggml** (MIT): el oído. Con él va el detector de voz
  **[Silero VAD](https://github.com/snakers4/silero-vad)** (MIT).
- Sólo en Windows: **[Git for Windows](https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.2)** (MinGit,
  GPL-2.0; en ese enlace está su código) y las bibliotecas de Visual C++ de Microsoft, redistribuibles según su licencia.

## Modelos de IA

Daimon no redistribuye modelos de lenguaje: los baja del repositorio de cada autor. El modelo local, Daimon-O, reúne
Gemma 4 E2B (Google, Apache-2.0), Mellum 2.1 (JetBrains, Apache-2.0), GLM-OCR (Z.ai, MIT) y Qwen3-VL 2B (Qwen,
Apache-2.0). Quien cargue otro es responsable de cumplir su licencia.
