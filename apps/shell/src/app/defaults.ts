import type { PendingTask } from './settingsTypes';

// Start empty: proposals are populated by the real system scan (proactive
// 'task' / the "Proponer Tarea" trigger), not by hardcoded placeholders.
export const DEFAULT_PENDING_TASKS: PendingTask[] = [];