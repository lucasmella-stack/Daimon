import { useEffect, useState } from 'react';

import { readProgramSelected, type ProgramId } from './programChoice';
import { EDITOR_CHOICE_EVENT } from './editorChoiceEvent';
import { readTeamSelected } from './teamChoice';

export interface EditorChoice {
  program: ProgramId | null;
  team: boolean;
}

function readChoice(): EditorChoice {
  return { program: readProgramSelected(), team: readTeamSelected() };
}

/** La elección guardada del editor, al día con lo que se elija en su selector. */
export function useEditorChoice(): EditorChoice {
  const [choice, setChoice] = useState<EditorChoice>(readChoice);
  useEffect(() => {
    const reread = () => setChoice(readChoice());
    window.addEventListener(EDITOR_CHOICE_EVENT, reread);
    return () => window.removeEventListener(EDITOR_CHOICE_EVENT, reread);
  }, []);
  return choice;
}
