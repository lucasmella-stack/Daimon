// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const runHostCommand = vi.fn();
vi.mock('../app/hostCommands', () => ({ runHostCommand: (cmd: string) => runHostCommand(cmd) }));

import { useCurrentBranch } from './useCurrentBranch';

afterEach(() => {
  cleanup();
  runHostCommand.mockReset();
});

describe('useCurrentBranch', () => {
  it('lee la rama del repo', async () => {
    runHostCommand.mockResolvedValue({ exitCode: 0, stdout: 'main\n', stderr: '' });
    const { result } = renderHook(() => useCurrentBranch(true));
    await waitFor(() => expect(result.current).toBe('main'));
    expect(runHostCommand).toHaveBeenCalledWith('git branch --show-current');
  });

  it('apagado no pregunta ni muestra nada', () => {
    const { result } = renderHook(() => useCurrentBranch(false));
    expect(result.current).toBeNull();
    expect(runHostCommand).not.toHaveBeenCalled();
  });

  it('si git falla no inventa una rama', async () => {
    runHostCommand.mockResolvedValue({ exitCode: 1, stdout: 'main\n', stderr: 'fatal' });
    const { result } = renderHook(() => useCurrentBranch(true));
    await waitFor(() => expect(runHostCommand).toHaveBeenCalled());
    await Promise.resolve();
    expect(result.current).toBeNull();
  });
});
