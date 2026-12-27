import { useEffect, useRef, useState } from 'react';
import { IconMicrophone, IconPlayerStopFilled } from '@tabler/icons-react';

import { PROFILE_FIELDS, type PersonProfile, type ProfileEntry, type ProfileFieldId } from '../../app/profile';
import {
  INTERVIEW_INTRO,
  INTERVIEW_QUESTIONS,
  answer,
  back,
  begin,
  currentField,
  skip,
  startInterview,
  type InterviewState,
} from '../../app/profileInterview';
import { summarizeAnswer } from '../../app/profileSummary';
import { captureShortcuts } from '../../app/shortcutCapture';
import type { ApprovedKeys } from '../../hooks/useShortcutsState';
import { BrandMark } from '../BrandMark';
import { Button, FOCUS_RING, Group } from '../ui/panel';
import { ProfileEntryRow } from './ProfileSection';

/** Escuchar para dictar: lo que el recorrido necesita de la voz. */
export interface InterviewListening {
  startListening: () => void | Promise<unknown>;
  stopListening: () => Promise<void>;
  subscribeTranscripts: (listener: (text: string) => void) => () => void;
}

interface ProfileInterviewProps {
  profile: PersonProfile;
  /** Guarda la ficha revisada. Recién acá se escribe algo. */
  onSave: (entries: PersonProfile['entries']) => void;
  onClose: () => void;
  /** Decir una pregunta en voz alta; sin esto, sólo por escrito. */
  speak?: (text: string) => void;
  listening?: InterviewListening;
  /** El modelo local para resumir; sin él, queda lo dicho. */
  localModel: string | null;
  /** Las teclas aprobadas por el sistema: sólo esas se dibujan. */
  keys: ApprovedKeys;
}

function Key({ children }: { children: string }) {
  return <kbd className="keycap rounded-md px-1.5 py-0.5 font-mono text-2xs text-ink">{children}</kbd>;
}

/**
 * "Daimon pregunta" (etapa 3 del recorrido de Ajustes, §4.2 y §4.3 de la spec):
 * Daimon hace las cuatro preguntas de la ficha, una por vez, hablando si tiene voz
 * y siempre por escrito. Se contesta escribiendo, con el micrófono, o con las
 * teclas de verdad (Alt+Z mantener y hablar, Alt+X escribir), que se dibujan sólo
 * si el sistema las aprobó. Al final, la revisión: la ficha completa, cada
 * casillero editable y con su candado. Nada se guarda antes.
 */
export function ProfileInterview({ profile, onSave, onClose, speak, listening, localModel, keys }: ProfileInterviewProps) {
  const [state, setState] = useState<InterviewState>(() =>
    startInterview(Object.fromEntries(PROFILE_FIELDS.map(({ id }) => [id, profile.entries[id].text]))),
  );
  const [draft, setDraft] = useState('');
  const [hearing, setHearing] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [locks, setLocks] = useState<Record<ProfileFieldId, boolean>>(
    () => Object.fromEntries(PROFILE_FIELDS.map(({ id }) => [id, profile.entries[id].locked])) as Record<ProfileFieldId, boolean>,
  );
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  // Quien llama los arma en cada render: se lee el último sin volver a correr los efectos
  // (si no, la pregunta se diría una y otra vez y el micrófono se cortaría solo).
  const voice = useRef({ speak, listening });
  voice.current = { speak, listening };
  const field = currentField(state);
  const question = INTERVIEW_QUESTIONS[field];

  // Lo que dice Daimon, en voz alta además de escrito: el aviso y cada pregunta.
  const spoken = state.stage === 'intro' ? INTERVIEW_INTRO : state.stage === 'question' ? question : null;
  useEffect(() => {
    if (spoken) voice.current.speak?.(spoken);
  }, [spoken]);

  // Mientras hay una pregunta abierta, Alt+Z y Alt+X la contestan a ella.
  useEffect(() => {
    if (state.stage !== 'question') return;
    return captureShortcuts({
      onTranscript: (text) => setDraft((current) => (current ? `${current} ${text}` : text)),
      onWrite: () => fieldRef.current?.focus(),
    });
  }, [state.stage]);

  // El micrófono de la pantalla: lo que se va oyendo cae en el campo.
  const unsubscribe = useRef<(() => void) | null>(null);
  const stopHearing = async () => {
    const listening = voice.current.listening;
    if (!listening || !unsubscribe.current) return;
    await listening.stopListening();
    unsubscribe.current();
    unsubscribe.current = null;
    setHearing(false);
  };
  const toggleHearing = () => {
    const listening = voice.current.listening;
    if (!listening) return;
    if (hearing) return void stopHearing();
    unsubscribe.current = listening.subscribeTranscripts((text) =>
      setDraft((current) => (current ? `${current} ${text}` : text)),
    );
    void listening.startListening();
    setHearing(true);
  };
  // Al irse con el micrófono abierto, se cierra.
  useEffect(
    () => () => {
      if (unsubscribe.current) {
        unsubscribe.current();
        void voice.current.listening?.stopListening();
      }
    },
    [],
  );

  const next = async () => {
    await stopHearing();
    const said = draft.trim();
    setDraft('');
    if (!said) {
      setState(skip(state));
      return;
    }
    setThinking(true);
    const summary = await summarizeAnswer(question, said, { localModel });
    setThinking(false);
    setState((current) => answer(current, summary));
  };

  if (state.stage === 'review') {
    const entries = Object.fromEntries(
      PROFILE_FIELDS.map(({ id }) => [id, { text: state.answers[id], locked: locks[id] } satisfies ProfileEntry]),
    ) as PersonProfile['entries'];
    return (
      <div className="space-y-4" data-private="">
        <Group label="Así quedó" help="Corregí lo que haga falta y elegí el candado de cada dato. Recién al guardar queda en tu ficha.">
          {PROFILE_FIELDS.map(({ id, label }) => (
            <ProfileEntryRow
              key={id}
              label={label}
              entry={entries[id]}
              onChange={(patch) => {
                if (patch.text !== undefined) setState({ ...state, answers: { ...state.answers, [id]: patch.text } });
                if (patch.locked !== undefined) setLocks({ ...locks, [id]: patch.locked });
              }}
            />
          ))}
        </Group>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setState(back(state))}>
            Atrás
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Descartar
          </Button>
          <Button variant="primary" onClick={() => onSave(entries)}>
            Guardar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-private="">
      <div className="flex items-start gap-3">
        <BrandMark className="h-12 w-12 shrink-0 object-contain" />
        <p className="pt-1 text-sm leading-relaxed text-ink" aria-live="polite">
          {state.stage === 'intro' ? INTERVIEW_INTRO : question}
        </p>
      </div>

      {state.stage === 'intro' ? (
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Ahora no
          </Button>
          <Button variant="primary" onClick={() => setState(begin(state))}>
            Empezar
          </Button>
        </div>
      ) : (
        <>
          <p className="text-2xs text-ink-faint">
            Pregunta {state.index + 1} de {PROFILE_FIELDS.length}
          </p>
          <div className="flex items-start gap-2">
            <textarea
              ref={fieldRef}
              aria-label="Tu respuesta"
              rows={3}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={state.answers[field] || 'Escribí o hablá…'}
              className={`w-full resize-none rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`}
            />
            {listening && (
              <button
                type="button"
                aria-label={hearing ? 'Dejar de escuchar' : 'Hablar'}
                aria-pressed={hearing}
                onClick={toggleHearing}
                className={`press flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${FOCUS_RING} ${hearing ? 'keycap text-ink' : 'text-ink-muted hover:text-ink'}`}
              >
                {hearing ? <IconPlayerStopFilled size={16} /> : <IconMicrophone size={18} stroke={1.75} />}
              </button>
            )}
          </div>
          {(keys.talk || keys.write) && (
            // Los atajos se aprenden usándolos (D6): a la vista sólo si el sistema los aprobó.
            <p className="flex flex-wrap items-center gap-2 text-2xs text-ink-faint">
              {keys.talk && (
                <span className="flex items-center gap-1">
                  Mantené <Key>{keys.talk}</Key> y hablá
                </span>
              )}
              {keys.write && (
                <span className="flex items-center gap-1">
                  <Key>{keys.write}</Key> para escribir
                </span>
              )}
            </p>
          )}
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={() => setState(back(state))} disabled={state.index === 0 || thinking}>
              Atrás
            </Button>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setState(skip(state))} disabled={thinking}>
                Saltear
              </Button>
              <Button variant="primary" onClick={() => void next()} disabled={thinking}>
                {thinking ? 'Anotando…' : 'Siguiente'}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
