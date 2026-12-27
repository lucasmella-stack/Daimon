import type { BubbleState } from '@daimon/core';

import type { VoiceProfile } from '../voice/index.js';
import type { FillerKind } from '../voice/thinkingFillers.js';

export interface VoiceUtterance {
  id: number;
  text: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

export type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

export interface VoiceHookResult {
  amplitude: number;
  state: BubbleState;
  isListening: boolean;
  /**
   * El micrófono en uso entrega la sala SIN la voz de Daimon (cancelación de
   * eco del sistema). Cuando es `true` se puede escuchar mientras habla —o sea,
   * interrumpirlo—; cuando es `false` hay que turnarse, porque el micrófono lo
   * oiría a él y se cortaría solo.
   */
  canBargeIn: boolean;
  /** `livePartials`: entregar por `subscribePartials` lo que se va diciendo. */
  /** Se cumple con `false` si el micrófono no abrió. */
  startListening: (options?: { livePartials?: boolean }) => Promise<boolean>;
  /** Se cumple cuando ya llegó todo lo que se había dicho hasta el corte. */
  /** `discard`: lo que el micrófono todavía no entregó se tira (cerrar), en vez de mandarse. */
  stopListening: (options?: { discard?: boolean }) => Promise<void>;
  /**
   * Cada frase transcripta, en el momento en que llega y sin pasar por el estado de React.
   * Para quien junta varias frases y tiene que saber que ya las tiene todas (mantener para
   * hablar). Devuelve cómo dejar de escuchar.
   */
  subscribeTranscripts: (listener: (text: string) => void) => () => void;
  /** Lo que va de la frase en curso. Vacío: la frase terminó sin texto. */
  subscribePartials: (listener: (text: string) => void) => () => void;
  /** Le hablaste encima y se calló: quien esté armando la respuesta tiene que frenarla. */
  subscribeInterruptions?: (listener: () => void) => () => void;
  speak: (text: string) => Promise<void>;
  /** `private`: la frase es de una respuesta armada con datos privados (ver `useVoice`). */
  enqueueSpeak: (text: string, request?: { private?: boolean }) => Promise<void>;
  /** Una frase de espera ya grabada, detrás de lo que esté sonando. `false`: no había ninguna lista. */
  speakFiller: (request?: { private?: boolean; kind?: FillerKind }) => boolean;
  /**
   * Un ruidito grabado (por ejemplo «procesando») en la cola de la voz, sin pasar por el motor.
   * Sólo suena con voces que saben tocar audios grabados; con las demás no hace nada.
   */
  playCue?: (url: string) => void;
  cancelSpeech: () => void;
  awaitSpeechQueue: () => Promise<void>;
  transcript: string;
  utterance: VoiceUtterance | null;
  activeProfile: VoiceProfile;
  profiles: VoiceProfile[];
  setProfile: (profileId: string) => void;
  importCustomVoice: (file: File) => Promise<void>;
  isImportingVoice: boolean;
  voiceError: string | null;
}
/** Lo que el dictado en vivo le entrega al input, además de cada frase final. */
export interface DictationLive {
  onPartial: (text: string) => void;
  /** Ya llegó todo lo que se había dicho antes de apagar el micrófono. */
  onSettled: () => void;
}
