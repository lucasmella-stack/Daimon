import { describe, expect, it } from 'vitest';

import { INTERVIEW_QUESTIONS, answer, back, begin, currentField, skip, startInterview } from './profileInterview';
import { MAX_PROFILE_ENTRY_CHARS, PROFILE_FIELDS } from './profile';

describe('el recorrido de "Daimon pregunta"', () => {
  it('hay una pregunta por casillero de la ficha', () => {
    expect(Object.keys(INTERVIEW_QUESTIONS).sort()).toEqual(PROFILE_FIELDS.map((f) => f.id).sort());
  });

  it('del aviso a las cuatro preguntas, en orden, y después la revisión', () => {
    let state = begin(startInterview());
    const asked = [];
    while (state.stage === 'question') {
      asked.push(currentField(state));
      state = answer(state, `  respuesta a ${currentField(state)}  `);
    }

    expect(asked).toEqual(PROFILE_FIELDS.map((f) => f.id));
    expect(state.stage).toBe('review');
    expect(state.answers.work).toBe('respuesta a work');
  });

  it('saltear deja lo que el casillero ya tenía', () => {
    let state = begin(startInterview({ work: 'Músico' }));
    state = skip(state);

    expect(state.answers.work).toBe('Músico');
    expect(currentField(state)).toBe('help');
  });

  it('una respuesta larga se recorta al largo de la ficha', () => {
    const state = answer(begin(startInterview()), 'x'.repeat(MAX_PROFILE_ENTRY_CHARS + 50));
    expect(state.answers.work).toHaveLength(MAX_PROFILE_ENTRY_CHARS);
  });

  it('atrás vuelve a la pregunta anterior, y desde la revisión a la última', () => {
    let state = begin(startInterview());
    state = answer(state, 'a');
    expect(currentField(back(state))).toBe('work');

    for (let i = 0; i < 3; i += 1) state = answer(state, 'b');
    expect(state.stage).toBe('review');
    const again = back(state);
    expect(again.stage).toBe('question');
    expect(currentField(again)).toBe('grow');
  });
});
