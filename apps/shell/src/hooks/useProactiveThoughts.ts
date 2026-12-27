import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { BubbleState } from '@daimon/core';

import { fetchJson } from '../app/http';
import { isQuietTime, privateContextField, systemPromptFor } from '../app/profile';
import type { ProactiveNotification, ProactiveThoughtType } from '../app/proactive';
import { clipForSpeech, MAX_SPOKEN_CHARS } from '../app/speech';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import type { PendingTask, ProposalTypeId } from '../app/settingsTypes';
import type { ChatHookResult } from './useChat';
import type { DaimonSettings } from '../app/settingsTypes';
import type { VoiceHookResult } from './useVoiceTypes';

interface UseProactiveThoughtsParams {
  settings: DaimonSettings;
  chat: ChatHookResult;
  voice: VoiceHookResult;
  voiceMode: boolean;
  manualState: BubbleState;
  setManualState: Dispatch<SetStateAction<BubbleState>>;
  setPendingTasks: Dispatch<SetStateAction<PendingTask[]>>;
  hasActiveNotification: boolean;
  onNotify: (notification: ProactiveNotification) => void;
}

function getHiddenPrompt(type: ProactiveThoughtType): string {
  if (type === 'joke') {
    return 'Acordate de un chiste corto y gracioso de programadores o de ciencia, y contamelo directamente. No saludes ni des rodeos. Solo deci el chiste de manera natural y conversacional.';
  }
  if (type === 'question') {
    return 'Hace una pregunta filosofica o simple para hacerme reflexionar, algo corto y directo sobre la tecnologia, la conciencia, la vida o nuestra simbiosis. Sin rodeos.';
  }
  return 'Propone una tarea de desarrollo o mantenimiento util para este proyecto (por ejemplo, optimizar un componente, documentar un modulo, refactorizar algo o escribir tests). Decime en una frase que tarea propones y por que.';
}

export function useProactiveThoughts({
  settings,
  chat,
  voice,
  voiceMode,
  manualState,
  setManualState,
  setPendingTasks,
  hasActiveNotification,
  onNotify,
}: UseProactiveThoughtsParams) {
  const lastActivityRef = useRef(Date.now());
  const isBusy = chat.isThinking || voice.state !== 'idle' || manualState !== 'idle';
  const wasBusyRef = useRef(isBusy);

  useEffect(() => {
    const handleActivity = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('keydown', handleActivity, true);
    window.addEventListener('click', handleActivity, true);
    return () => {
      window.removeEventListener('keydown', handleActivity, true);
      window.removeEventListener('click', handleActivity, true);
    };
  }, []);

  // 'task' proposals come from a real system scan, not the model's imagination:
  // ask the host which enabled scanners found something concrete.
  const scanProposals = useCallback(async () => {
    const enabled = (Object.entries(settings.proposalTypes) as Array<[ProposalTypeId, { enabled: boolean }]>)
      // Los avisos del traje no se escanean: los trae `useTrajeAvisos`.
      .filter(([id, c]) => c.enabled && id !== 'pc')
      .map(([k]) => k);
    if (enabled.length === 0) return;
    try {
      setManualState('thinking');
      const data = await fetchJson<{
        proposals?: Array<{ type: string; title: string; description: string; executable: boolean }>;
      }>(`${LOCAL_HOST_BASE_URL}/v1/proposals/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ types: enabled }),
      });
      const found = data.proposals ?? [];
      if (found.length === 0) return;
      setPendingTasks((current) => {
        // Dos escaneos traen la misma propuesta: la de antes no se repite (salía TIENDA dos veces).
        const nuevas = new Set(found.map((p) => p.title));
        const kept = current.filter((t) => t.status !== 'completed' && !nuevas.has(t.title)).slice(-2);
        const fresh: PendingTask[] = found.slice(0, 4).map((p, i) => ({
          id: `${Date.now()}-${i}`,
          title: p.title,
          description: p.description,
          status: 'pending',
          proposalType: (['cleanup', 'repos', 'system', 'drivers'] as const).includes(p.type as 'cleanup')
            ? p.type as ProposalTypeId
            : undefined,
          executable: p.executable,
        }));
        return [...kept, ...fresh];
      });
    } catch {
      // Host offline or scan failed — skip this proactive cycle silently.
    } finally {
      setManualState('idle');
    }
  }, [settings.proposalTypes, setManualState, setPendingTasks]);

  const triggerSpontaneousThought = useCallback(async (type: ProactiveThoughtType) => {
    if (chat.isThinking) return;
    if (hasActiveNotification) return;

    if (type === 'task') {
      await scanProposals();
      return;
    }

    const messages = [
      {
        role: 'system' as const,
        content: systemPromptFor('proactive'),
      },
      ...chat.history,
      { role: 'user' as const, content: getHiddenPrompt(type) },
    ];

    try {
      setManualState('thinking');
      const data = await fetchJson<{
        choices?: Array<{ message?: { content?: string } }>;
        daimon?: { used_private?: unknown };
      }>(
        `${chat.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: chat.model,
            ...privateContextField(),
            messages,
            stream: false,
            temperature: 0.8,
            max_tokens: 120,
          }),
        },
      );
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) return;
      const usedPrivate = data.daimon?.used_private === true;

      // 'task' is handled earlier by scanProposals(); here only joke/question.
      const now = Date.now();
      onNotify({
        id: `proactive-${now}`,
        type,
        text,
        createdAt: now,
        expiresAt: now + settings.proactiveNotificationTtl * 1000,
        ...(usedPrivate ? { private: true } : {}),
      });

      if (voiceMode) {
        const wasListening = voice.isListening;
        if (wasListening) voice.stopListening();
        void voice.enqueueSpeak(clipForSpeech(text, MAX_SPOKEN_CHARS), { private: usedPrivate });
        if (wasListening) {
          await voice.awaitSpeechQueue();
          void voice.startListening();
        }
      }
    } catch {
      // Model unreachable — the thought simply doesn't happen this cycle.
    } finally {
      setManualState('idle');
    }
  }, [
    chat,
    hasActiveNotification,
    onNotify,
    scanProposals,
    setManualState,
    settings.proactiveNotificationTtl,
    voice,
    voiceMode,
  ]);

  useEffect(() => {
    if (wasBusyRef.current && !isBusy) {
      lastActivityRef.current = Date.now();
    }
    wasBusyRef.current = isBusy;
  }, [isBusy]);

  useEffect(() => {
    if (!settings.proactiveEnabled) return;

    const intervalId = window.setInterval(() => {
      const isIdle = Date.now() - lastActivityRef.current > settings.proactiveInterval * 1000;

      if (
        isIdle
        // Etapa 5 del recorrido de Ajustes: en tu horario de no molestar ("tu semana")
        // Daimon no habla por su cuenta. "Probar un pensamiento" a mano sí anda.
        && !isQuietTime(settings.profile.week, new Date())
        && !hasActiveNotification
        && !chat.isThinking
        && voice.state === 'idle'
        && manualState === 'idle'
      ) {
        lastActivityRef.current = Date.now();
        // Las propuestas ya no salen a la suerte: las escanea `usePropuestasAvisos` a hora fija.
        const types: ProactiveThoughtType[] = ['joke', 'question'];
        const selected = types[Math.floor(Math.random() * types.length)] ?? 'joke';
        void triggerSpontaneousThought(selected);
      }
    }, 2000);

    return () => window.clearInterval(intervalId);
  }, [
    settings.proactiveEnabled,
    settings.proactiveInterval,
    settings.profile.week,
    hasActiveNotification,
    chat.isThinking,
    voice.state,
    manualState,
    triggerSpontaneousThought,
  ]);

  return triggerSpontaneousThought;
}

export type { ProactiveThoughtType };
