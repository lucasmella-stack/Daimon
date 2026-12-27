import type { BubblePresentation } from "../../app/bubblePresentation";
import { CrtEyes } from "../bubble/CrtEyes.js";

interface VoiceSphereButtonProps {
  size: number;
  presentation: BubblePresentation;
  onClick: () => void;
}

/** La misma pantallita clickeable (voz) inyectada en editor y radar, a distinta escala. */
export function VoiceSphereButton({ size, presentation, onClick }: VoiceSphereButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Hablar con daimon"
      className="shrink-0 cursor-pointer transition-transform hover:scale-110"
    >
      <CrtEyes
        state={presentation.bubbleState}
        amplitude={presentation.activeAmplitude}
        size={size}
      />
    </button>
  );
}
