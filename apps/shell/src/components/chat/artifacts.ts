// El canvas vive en `@daimon/core`: lo comparte el teléfono. Se re-exporta para los de acá.
export {
  buildSrcDoc,
  CANVAS_SANDBOX,
  CANVAS_STATE_MESSAGE,
  CANVAS_STORAGE,
  extractArtifacts,
  isolatedPage,
  stripArtifactCode,
  withCanvasReporter,
  type ArtifactData,
} from "@daimon/core";
