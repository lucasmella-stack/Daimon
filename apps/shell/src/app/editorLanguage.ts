export type EditorLanguage =
  | 'javascript'
  | 'typescript'
  | 'jsx'
  | 'python'
  | 'rust'
  | 'json'
  | 'markdown'
  | 'html'
  | 'css'
  | 'plain';

const BY_EXTENSION: Record<string, EditorLanguage> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  jsx: 'jsx',
  tsx: 'jsx',
  py: 'python',
  rs: 'rust',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  css: 'css',
};

/** Maps a workspace path to the highlighting language by its extension. */
export function languageForPath(path: string): EditorLanguage {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'plain';
  const ext = name.slice(dot + 1).toLowerCase();
  return BY_EXTENSION[ext] ?? 'plain';
}
