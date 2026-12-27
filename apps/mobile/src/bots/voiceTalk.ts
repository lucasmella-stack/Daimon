import type { AudioPlayer, AudioSource } from "expo-audio";
import { startSpeechWatch, watchSpeech } from "@daimon/core";

/** `off`: la charla por voz está cerrada. */
export type VoiceStage = "off" | "listening" | "transcribing" | "thinking" | "speaking";

/** Cada cuánto se mira el nivel del micrófono mientras se escucha. */
export const LEVEL_EVERY_MS = 100;

const NOTHING_HEARD = "No te escuché. Tocá los ojos para volver a hablar.";

/** Por qué se cortó: se salió de la pantalla. */
const GONE = "gone";

/** La grabadora, sin React ni Expo: lo que la charla necesita de ella. */
export interface TalkMicrophone {
  /** Pide permiso; `false` si la persona no lo dio. */
  allow: () => Promise<boolean>;
  prepare: () => Promise<void>;
  record: () => void;
  /** El nivel de ahora, en dB; `undefined` si no hay lectura. */
  level: () => number | undefined;
  /** Suelta el micrófono (también si no llegó a grabar) y devuelve lo grabado. */
  release: () => Promise<string | null>;
}

export interface TalkDeps {
  microphone: TalkMicrophone;
  player: Pick<AudioPlayer, "addListener" | "pause" | "play"> & { replace: (source: AudioSource) => void };
  /** Dónde está el audio de una respuesta (afuera de casa se baja antes de sonar). */
  source: (replyId: string) => Promise<AudioSource>;
  transcribe: (uri: string) => Promise<string>;
  /** Manda lo dicho como un mensaje y devuelve la respuesta. */
  send: (text: string) => Promise<{ id: string; content: string } | null>;
  onStage: (stage: VoiceStage) => void;
  onError: (message: string) => void;
}

/** Una charla abierta: desde que se tocan los ojos hasta que se cierra. */
interface Talk {
  stage: VoiceStage;
  /** Todavía se pide el permiso del micrófono. */
  asking: boolean;
  cut: AbortController;
  /** Se cerró con algo dicho: se manda, la respuesta queda escrita y no se vuelve a escuchar. */
  closing: boolean;
  /** Si en lo que se está escuchando ya se oyó habla. */
  heard: boolean;
  /** Deja de escuchar ya, sin esperar el silencio. */
  finish: (() => void) | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Espera a que el reproductor termine lo que está diciendo, a que se corte la charla o a que falle.
 * Devuelve el error del reproductor, o `null`: sin mirar el error, una respuesta que el host no pudo
 * decir (404, 502) dejaba la charla en «hablando» para siempre.
 */
export function untilFinished(player: Pick<AudioPlayer, "addListener">, cut: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const finish = (error: string | null) => {
      subscription.remove();
      cut.removeEventListener("abort", onCut);
      resolve(error);
    };
    const onCut = () => finish(null);
    const subscription = player.addListener("playbackStatusUpdate", (status) => {
      if (status.didJustFinish || status.error) finish(status.error ?? null);
    });
    cut.addEventListener("abort", onCut);
  });
}

/**
 * El orden de la charla por voz, sin React: escucha, pasa lo dicho a texto, lo manda, dice la respuesta
 * y vuelve a escuchar. Hay una sola charla abierta (`talk`), y cerrarla la suelta en el acto: lo que
 * tenía en vuelo ya no puede volver a abrir el micrófono ni tocar la pantalla (22/12: se tocaba para
 * cortar, no había palabras y la charla seguía escuchando con la pantalla en «cerrada»).
 */
export class VoiceTalk {
  private talk: Talk | null = null;
  /** Las que se cerraron con algo dicho y todavía lo están mandando. */
  private readonly sending = new Set<Talk>();
  /** El micrófono es uno: nadie lo prepara hasta que el anterior lo soltó. */
  private released: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: TalkDeps) {}

  /**
   * Los ojos: abre la charla, o la cierra si ya está abierta. Cerrarla mientras escucha, con algo ya
   * dicho, no lo pierde: lo manda y la respuesta queda escrita.
   */
  async toggle(): Promise<void> {
    const open = this.talk;
    if (!open) return this.start();
    // Todavía se pide el permiso: para la pantalla está cerrada, y un segundo toque quiere lo mismo.
    if (open.stage === "off") return;
    if (open.stage === "listening" && open.heard) {
      open.closing = true;
      this.sending.add(open);
      this.letGo(open);
      open.finish?.();
      return;
    }
    this.cut(open);
  }

  /**
   * Se dejó de mirar la charla (otra pantalla, otra app): se corta lo abierto; lo que ya se estaba mandando sigue.
   * El cartel del permiso de Android también manda la app atrás: mientras se pide, no se corta.
   */
  leave(): void {
    if (this.talk && !this.talk.asking) this.cut(this.talk);
  }

  /**
   * Al cerrarse la pantalla: se corta todo, también lo que se estaba mandando. La grabadora y el
   * reproductor los suelta Expo en ese momento: no se los toca, y si ya no contestan no es un error.
   */
  dispose(): void {
    const open = this.talk ? [this.talk, ...this.sending] : [...this.sending];
    this.talk = null;
    this.sending.clear();
    for (const talk of open) {
      talk.cut.abort(GONE);
      talk.finish?.();
    }
  }

  private async start(): Promise<void> {
    const talk: Talk = { stage: "off", asking: true, cut: new AbortController(), closing: false, heard: false, finish: null };
    this.talk = talk;
    try {
      const allowed = await this.deps.microphone.allow();
      talk.asking = false;
      if (talk.cut.signal.aborted) return;
      if (allowed) await this.run(talk);
      else this.deps.onError("Daimon no tiene permiso para usar el micrófono.");
    } catch (error) {
      if (!talk.cut.signal.aborted) this.deps.onError(messageOf(error));
    } finally {
      this.sending.delete(talk);
      this.letGo(talk);
    }
  }

  private async run(talk: Talk): Promise<void> {
    const cut = talk.cut.signal;
    while (!cut.aborted && !talk.closing) {
      const recording = await this.listen(talk);
      if (cut.aborted) return;
      if (recording === null) {
        if (!talk.closing) this.deps.onError(NOTHING_HEARD);
        return;
      }
      this.show(talk, "transcribing");
      const said = await this.deps.transcribe(recording);
      if (cut.aborted) return;
      if (!said) continue; // ruido sin palabras: se vuelve a escuchar, salvo que se haya cerrado
      this.show(talk, "thinking");
      const reply = await this.deps.send(said);
      if (cut.aborted || talk.closing) return;
      if (!reply?.content.trim()) return; // el turno falló: el error ya está en la charla
      await this.speak(talk, reply.id);
    }
  }

  /** Escucha hasta que la persona termina de hablar; `null` si no habló nadie o se cortó. */
  private async listen(talk: Talk): Promise<string | null> {
    const { microphone } = this.deps;
    const cut = talk.cut.signal;
    await this.released;
    if (cut.aborted) return null;
    talk.heard = false;
    this.show(talk, "listening");
    let spoke = false;
    let recording: string | null = null;
    try {
      await microphone.prepare();
      // Se pudo cortar mientras se preparaba: no se llega a grabar.
      if (!cut.aborted) {
        microphone.record();
        spoke = await this.untilQuiet(talk);
      }
    } finally {
      const released = microphone.release();
      this.released = released.catch(() => undefined);
      recording = await released.catch((error: unknown) => {
        if (cut.reason !== GONE) this.deps.onError(`No pude cortar el micrófono: ${messageOf(error)}`);
        return null;
      });
    }
    return spoke && !cut.aborted ? recording : null;
  }

  private untilQuiet(talk: Talk): Promise<boolean> {
    return new Promise((resolve) => {
      let watch = startSpeechWatch(Date.now());
      const stop = (spoke: boolean) => {
        clearInterval(timer);
        talk.finish = null;
        resolve(spoke);
      };
      const timer = setInterval(() => {
        const step = watchSpeech(watch, this.deps.microphone.level(), Date.now());
        watch = step.watch;
        talk.heard = watch.heard;
        if (step.verdict !== "listening") stop(step.verdict === "done");
      }, LEVEL_EVERY_MS);
      talk.finish = () => stop(talk.heard);
    });
  }

  /** Dice la respuesta. Si no se puede, queda escrita: se avisa y se sigue escuchando. */
  private async speak(talk: Talk, replyId: string): Promise<void> {
    const cut = talk.cut.signal;
    const { player } = this.deps;
    this.show(talk, "speaking");
    try {
      const source = await this.deps.source(replyId);
      if (cut.aborted) return;
      player.replace(source);
      const finished = untilFinished(player, cut);
      player.play();
      const failed = await finished;
      if (failed) throw new Error(failed);
    } catch (error) {
      if (!cut.aborted) this.deps.onError(`No pude decir la respuesta en voz alta: ${messageOf(error)}`);
    }
  }

  private cut(talk: Talk): void {
    talk.cut.abort();
    talk.finish?.();
    this.deps.player.pause();
    this.letGo(talk);
  }

  private show(talk: Talk, stage: VoiceStage): void {
    talk.stage = stage;
    if (this.talk === talk) this.deps.onStage(stage);
  }

  private letGo(talk: Talk): void {
    if (this.talk !== talk) return;
    this.talk = null;
    this.deps.onStage("off");
  }
}
