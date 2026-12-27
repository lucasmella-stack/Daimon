import { describe, expect, it } from 'vitest';

import { getActiveProject, setActiveProject, subscribeActiveProject } from './activeProject';

describe('activeProject store', () => {
  it('holds the selection and notifies subscribers', () => {
    const seen: Array<string | null> = [];
    const stop = subscribeActiveProject(() => seen.push(getActiveProject()?.id ?? null));
    setActiveProject({ id: 'prj_1', name: 'Tesis' });
    expect(getActiveProject()).toEqual({ id: 'prj_1', name: 'Tesis' });
    setActiveProject(null);
    expect(getActiveProject()).toBeNull();
    stop();
    setActiveProject({ id: 'prj_2', name: 'Otro' });
    expect(seen).toEqual(['prj_1', null]);
    setActiveProject(null);
  });
});
