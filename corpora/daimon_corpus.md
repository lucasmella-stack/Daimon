# Daimon — manual operativo del propio sistema

> Qué corre, dónde, y qué se decidió con números. Actualizado 2026-11-28.

## Canonical facts (key = value)

- daimon.model = Daimon-O (Gemma 4 E2B, GLM-OCR, Qwen3-VL 2B, Mellum 2.1)
- daimon.model.chat.port = 8005 (el modelo que conversa y ve)
- daimon.model.code.port = 8000 (Mellum 2.1, código)
- daimon.helper.port = 8002 (Qwen auxiliar, saludos)
- daimon.hostrs.port = 8180 (host-rs, router y auth)
- daimon.hostpython.port = 8082 (host-python, API y Kernel)
- daimon.embeddings.port = 8091 (embeddinggemma-2)
- daimon.rag.port = 5050 (MonkeyGrab)
- daimon.voice.port = 7869 (Piper en CPU; XTTS opcional)
- daimon.whisper.port = 8001 (oído, whisper.cpp)
- daimon.shell.port = 5273 (la app)
- daimon.tmp = /tmp es RAM: usar ~/.cache/daimon/tmp
- daimon.up = scripts/daimon up (up, down, status, logs)

## Qué es

Daimon es el asistente personal local-first de su operador. El modelo local
se llama Daimon-O y son cuatro modelos chicos: uno conversa, uno lee el texto
de una captura, uno describe imágenes y uno programa. Lo acompañan un auxiliar
para los saludos, memoria (misMEM), voz y oído, y manos digitales (navegador,
computadora, código) coordinadas por el Agent Kernel. La nube es opt-in.

## Servicios y cómo se levantan

`scripts/daimon up` levanta los servicios con los puertos del `.env`;
`scripts/daimon status` muestra cuáles están arriba y `scripts/daimon down`
los apaga. El núcleo (charla y visión) lee `.daimon-runtime/nucleo.env` y el
de código `.daimon-runtime/local-model.codigo.env`. La app de escritorio lleva
la pantalla compilada adentro: después de un cambio hay que recompilarla y
reiniciar.

## Modelo local

Daimon-O pide 14,6 GB de disco y una placa de 4 GB (o 16 GB de RAM sin
placa). Son cuatro modelos y van juntos: no hay variante sin Mellum.
Cerebro → Modelos muestra qué modelos entran en el equipo y los descarga.
Otros modelos que se pueden poner en uso: Gemma 4 E4B y Qwen3 1.7B.

## Conocimiento y skills

Cerebro lista como módulos los `corpora/*_corpus.md`. Cada módulo tiene un
`spore.toml` con palabras clave para el router de host-rs; cuando una pregunta
cae en él, su texto va en el prompt del turno (no hay estados KV compilados).
Los módulos `skill_*` (tdd, debugging, verification, brainstorming) son
procesos de trabajo, no manuales de herramientas. El kernel guarda la
identidad y los espejos de carácter como hechos con "es / no es".

## Reglas duras

Verde no significa que funciona: se verifica el artefacto. Todo fix trae un
test que primero falló. Ningún error se traga. Lo que no se probó se dice.
Cuando la memoria no devuelve nada, se dice "no tengo registro".
