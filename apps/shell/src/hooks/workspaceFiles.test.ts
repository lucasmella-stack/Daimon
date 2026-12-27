import { describe, expect, it } from 'vitest';

import { findNodeByPath, flattenFiles, type FileNode } from './useWorkspaceFiles';

const TREE: FileNode[] = [
  {
    name: 'apps',
    path: 'apps',
    isDir: true,
    children: [
      {
        name: 'shell',
        path: 'apps/shell',
        isDir: true,
        children: [{ name: 'main.tsx', path: 'apps/shell/main.tsx', isDir: false }],
      },
    ],
  },
  {
    name: 'repos',
    path: 'repos',
    isDir: true,
    children: [{ name: 'mi-repo', path: 'repos/mi-repo', isDir: true, children: [] }],
  },
  { name: 'README.md', path: 'README.md', isDir: false },
];

describe('findNodeByPath', () => {
  it('finds top-level and nested nodes', () => {
    expect(findNodeByPath(TREE, 'apps')?.name).toBe('apps');
    expect(findNodeByPath(TREE, 'repos/mi-repo')?.name).toBe('mi-repo');
    expect(findNodeByPath(TREE, 'apps/shell/main.tsx')?.isDir).toBe(false);
  });

  it('returns null for empty or missing paths', () => {
    expect(findNodeByPath(TREE, '')).toBeNull();
    expect(findNodeByPath(TREE, 'no/existe')).toBeNull();
  });
});

describe('flattenFiles', () => {
  it('lists only files, depth-first', () => {
    expect(flattenFiles(TREE)).toEqual([
      { name: 'main.tsx', path: 'apps/shell/main.tsx' },
      { name: 'README.md', path: 'README.md' },
    ]);
  });
});
