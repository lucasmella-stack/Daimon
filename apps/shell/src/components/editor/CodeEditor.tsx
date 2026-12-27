import { useMemo } from 'react';
import CodeMirror, { type Extension } from '@uiw/react-codemirror';
import { vscodeDark, vscodeLight } from '@uiw/codemirror-theme-vscode';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';

import { languageForPath, type EditorLanguage } from '../../app/editorLanguage';

export interface CodeEditorProps {
  path: string;
  value: string;
  onChange: (value: string) => void;
  theme: 'light' | 'dark';
}

function languageExtension(language: EditorLanguage): Extension[] {
  switch (language) {
    case 'javascript':
      return [javascript()];
    case 'typescript':
      return [javascript({ typescript: true })];
    case 'jsx':
      return [javascript({ jsx: true, typescript: true })];
    case 'python':
      return [python()];
    case 'rust':
      return [rust()];
    case 'json':
      return [json()];
    case 'markdown':
      return [markdown()];
    case 'html':
      return [html()];
    case 'css':
      return [css()];
    case 'plain':
      return [];
  }
}

/**
 * The real code editor: CodeMirror with line numbers, syntax highlighting per
 * extension, bracket matching, and its own in-file search (Ctrl+F).
 */
export function CodeEditor({ path, value, onChange, theme }: CodeEditorProps) {
  const extensions = useMemo(() => languageExtension(languageForPath(path)), [path]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme={theme === 'light' ? vscodeLight : vscodeDark}
      extensions={extensions}
      height="100%"
      style={{ height: '100%', fontSize: 'var(--text-xs)' }}
      basicSetup={{
        lineNumbers: true,
        foldGutter: true,
        highlightActiveLine: true,
        bracketMatching: true,
        autocompletion: true,
        searchKeymap: true,
      }}
    />
  );
}
