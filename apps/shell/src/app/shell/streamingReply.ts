export interface StreamingReplyVisibility {
  streamingReply: string;
  voiceMode: boolean;
  /** La orquestación de voz ya liberó la respuesta en curso para mostrarla. */
  liveReplyReleased: boolean;
}

/**
 * En chat de voz el transcript del asistente que va creciendo es parte de la UI
 * principal: la reproducción del audio no puede esconderlo hasta que el TTS
 * termine.
 */
export function visibleStreamingReply({
  streamingReply,
  voiceMode,
  liveReplyReleased,
}: StreamingReplyVisibility): string {
  return voiceMode || liveReplyReleased ? streamingReply : "";
}
