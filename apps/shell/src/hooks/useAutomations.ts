import { useCallback, useEffect, useRef, useState } from 'react';

import {
  appendRun,
  createAutomation,
  isDue,
  summarizeRuns7d,
  type Automation,
  type AutomationRun,
} from '../app/automations';
import { loadFromStorage, saveToStorage } from '../app/storage';

const AUTOMATIONS_KEY = 'daimon_automations';
const RUNS_KEY = 'daimon_automation_runs';
const TICK_MS = 30_000;

export interface AutomationsApi {
  automations: Automation[];
  runs: AutomationRun[];
  stats: { total: number; successful: number; failed: number };
  /** Ids currently executing — the UI shows a live spinner for them. */
  runningIds: string[];
  create: (input: { name: string; prompt: string; intervalMinutes: number }) => void;
  toggle: (id: string) => void;
  remove: (id: string) => void;
  runNow: (id: string) => Promise<void>;
}

/**
 * Owns the automation list, its run history and the scheduler tick.
 * Lives in App so automations keep firing no matter which view is open.
 */
export function useAutomations(
  execute: (prompt: string) => Promise<string | null>,
): AutomationsApi {
  const [automations, setAutomations] = useState<Automation[]>(() =>
    loadFromStorage<Automation[]>(AUTOMATIONS_KEY, []),
  );
  const [runs, setRuns] = useState<AutomationRun[]>(() =>
    loadFromStorage<AutomationRun[]>(RUNS_KEY, []),
  );
  const [runningIds, setRunningIds] = useState<string[]>([]);

  useEffect(() => {
    saveToStorage(AUTOMATIONS_KEY, automations);
  }, [automations]);

  useEffect(() => {
    saveToStorage(RUNS_KEY, runs);
  }, [runs]);

  // Refs so the interval closure always sees fresh state without re-arming.
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const automationsRef = useRef(automations);
  automationsRef.current = automations;
  const inFlight = useRef<Set<string>>(new Set());

  const runAutomation = useCallback(async (automation: Automation) => {
    if (inFlight.current.has(automation.id)) return;
    inFlight.current.add(automation.id);
    setRunningIds(current => [...current, automation.id]);

    const startedAt = Date.now();
    // Marcar lastRunAt al arrancar evita dobles disparos en generaciones lentas.
    setAutomations(current =>
      current.map(a => (a.id === automation.id ? { ...a, lastRunAt: startedAt } : a)),
    );

    try {
      const output = await executeRef.current(automation.prompt);
      setRuns(current =>
        appendRun(current, {
          id: `run-${startedAt}-${automation.id}`,
          automationId: automation.id,
          automationName: automation.name,
          at: startedAt,
          ok: output !== null,
          output: output ?? 'El modelo local no respondió.',
        }),
      );
    } finally {
      inFlight.current.delete(automation.id);
      setRunningIds(current => current.filter(id => id !== automation.id));
    }
  }, []);

  useEffect(() => {
    const tick = window.setInterval(() => {
      const now = Date.now();
      for (const automation of automationsRef.current) {
        if (isDue(automation, now)) void runAutomation(automation);
      }
    }, TICK_MS);
    return () => window.clearInterval(tick);
  }, [runAutomation]);

  const create = useCallback(
    (input: { name: string; prompt: string; intervalMinutes: number }) => {
      setAutomations(current => [...current, createAutomation(input, Date.now())]);
    },
    [],
  );

  const toggle = useCallback((id: string) => {
    setAutomations(current =>
      current.map(a => (a.id === id ? { ...a, enabled: !a.enabled } : a)),
    );
  }, []);

  const remove = useCallback((id: string) => {
    setAutomations(current => current.filter(a => a.id !== id));
    setRuns(current => current.filter(r => r.automationId !== id));
  }, []);

  const runNow = useCallback(
    async (id: string) => {
      const automation = automationsRef.current.find(a => a.id === id);
      if (automation) await runAutomation(automation);
    },
    [runAutomation],
  );

  const { successful, failed } = summarizeRuns7d(runs, Date.now());

  return {
    automations,
    runs,
    stats: { total: automations.length, successful, failed },
    runningIds,
    create,
    toggle,
    remove,
    runNow,
  };
}
