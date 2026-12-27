/* Automatizaciones locales: agentes con cronograma que corren prompts contra el
   LLM del stack. Lógica pura acá (testeable); el runner vive en useAutomations. */

export interface Automation {
  id: string;
  name: string;
  prompt: string;
  /** Minutes between runs while enabled. */
  intervalMinutes: number;
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  automationName: string;
  at: number;
  ok: boolean;
  output: string;
}

export interface AutomationTemplate {
  title: string;
  description: string;
  prompt: string;
  intervalMinutes: number;
}

export const MIN_INTERVAL_MINUTES = 5;
export const MAX_RUN_HISTORY = 100;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Due when enabled and one full interval passed since the last run (or creation). */
export function isDue(automation: Automation, now: number): boolean {
  if (!automation.enabled) return false;
  const reference = automation.lastRunAt ?? automation.createdAt;
  return now - reference >= automation.intervalMinutes * 60_000;
}

export function summarizeRuns7d(
  runs: AutomationRun[],
  now: number,
): { successful: number; failed: number } {
  let successful = 0;
  let failed = 0;
  for (const run of runs) {
    if (now - run.at > WEEK_MS) continue;
    if (run.ok) successful += 1;
    else failed += 1;
  }
  return { successful, failed };
}

export function createAutomation(
  input: { name: string; prompt: string; intervalMinutes: number },
  now: number,
): Automation {
  return {
    id: `auto-${now}-${Math.random().toString(36).slice(2, 8)}`,
    name: input.name.trim(),
    prompt: input.prompt.trim(),
    intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Math.round(input.intervalMinutes)),
    enabled: true,
    createdAt: now,
    lastRunAt: null,
  };
}

/** Newest first, capped so localStorage never grows unbounded. */
export function appendRun(runs: AutomationRun[], run: AutomationRun): AutomationRun[] {
  return [run, ...runs].slice(0, MAX_RUN_HISTORY);
}
