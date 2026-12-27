import type { ArtifactData } from "./ArtifactCanvas";

const BLANK_CANVAS_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Canvas Daimon</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      overflow: hidden;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #eef2ff;
      background:
        radial-gradient(circle at 15% 20%, rgba(99, 102, 241, 0.32), transparent 32rem),
        radial-gradient(circle at 85% 12%, rgba(20, 184, 166, 0.20), transparent 28rem),
        linear-gradient(145deg, #090a0f, #151722 58%, #10131d);
    }
    main {
      display: grid;
      min-height: 100dvh;
      place-items: center;
      padding: clamp(24px, 4vw, 44px);
    }
    .panel {
      display: grid;
      width: min(860px, 100%);
      grid-template-columns: minmax(0, 1.25fr) minmax(220px, 0.75fr);
      gap: clamp(22px, 4vw, 42px);
      align-items: end;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 32px;
      background: rgba(14, 16, 24, 0.78);
      box-shadow: 0 32px 90px rgba(0,0,0,0.42);
      padding: clamp(28px, 4.5vw, 50px);
      backdrop-filter: blur(18px);
    }
    .eyebrow {
      margin: 0 0 14px;
      color: #a5b4fc;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.18em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      max-width: 9ch;
      font-size: clamp(42px, 6.2vw, 80px);
      line-height: 0.9;
      letter-spacing: -0.06em;
    }
    p {
      max-width: 34ch;
      margin: 22px 0 0;
      color: rgba(238,242,255,0.68);
      font-size: clamp(15px, 1.7vw, 18px);
      line-height: 1.65;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: flex-end;
      margin-top: 0;
    }
    .chip {
      border: 1px solid rgba(165,180,252,0.24);
      border-radius: 999px;
      background: rgba(99,102,241,0.13);
      padding: 10px 14px;
      color: #c7d2fe;
      font-size: 13px;
      font-weight: 700;
    }
    @media (max-width: 720px) {
      body { overflow: auto; }
      main { padding: 22px; }
      .panel {
        display: block;
        padding: 28px;
      }
      h1 {
        max-width: 10ch;
        font-size: clamp(38px, 13vw, 58px);
      }
      .chips {
        justify-content: flex-start;
        margin-top: 28px;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="panel">
      <div>
        <p class="eyebrow">Canvas activo</p>
        <h1>Listo para crear.</h1>
        <p>Pedile a Daimon una web, app, landing, componente o prototipo. Si la respuesta trae HTML renderizable, se abre aca directamente.</p>
      </div>
      <div class="chips">
        <span class="chip">Apps</span>
        <span class="chip">Webs</span>
        <span class="chip">Canvas</span>
        <span class="chip">Imagen: reservado</span>
      </div>
    </section>
  </main>
</body>
</html>`;

export function buildBlankCanvasArtifact(): ArtifactData {
  return {
    id: "blank-canvas",
    title: "Canvas Daimon",
    language: "html",
    html: BLANK_CANVAS_HTML,
  };
}
