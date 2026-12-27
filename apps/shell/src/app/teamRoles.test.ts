import { describe, expect, it } from 'vitest';

import { ARQUITECTO_AGENT, PEON_AGENT, REVIEW_AGENT, readableOutput, reviewVerdict, roleLabel, teamRole } from './teamRoles';

const SPEC = {
  spec: 'Que `answer()` devuelva 42.',
  tasks: [
    { title: 'Cambiar answer', instructions: 'En app.py, answer() devuelve 42.' },
    { title: 'Probar', instructions: 'Correr pytest.' },
  ],
};

describe('teamRoles', () => {
  it('cada agente del Equipo tiene su puesto y su sello', () => {
    expect(teamRole(ARQUITECTO_AGENT)).toBe('arquitecto');
    expect(teamRole(REVIEW_AGENT)).toBe('arquitecto');
    expect(teamRole(PEON_AGENT)).toBe('peon');
    expect(teamRole('native-coder')).toBeNull();
    expect(roleLabel(REVIEW_AGENT)).toBe('Arquitecto · revisión');
    expect(roleLabel(PEON_AGENT)).toBe('Peón');
    expect(roleLabel('native-coder')).toBe('native-coder');
  });

  it('la spec se lee legible: la spec y las micro-tareas numeradas', () => {
    expect(readableOutput(ARQUITECTO_AGENT, JSON.stringify(SPEC))).toBe(
      'Que `answer()` devuelva 42.\n\nMicro-tareas:\n1. Cambiar answer\n2. Probar',
    );
  });

  it('el veredicto aprobado y el devuelto, con su corrección', () => {
    expect(reviewVerdict(REVIEW_AGENT, '{"approved": true}')).toBe('aprobada');
    expect(readableOutput(REVIEW_AGENT, '{"approved": true}')).toBe('Aprobada.');
    const back = '{"approved": false, "correction": " Falta el test. "}';
    expect(reviewVerdict(REVIEW_AGENT, back)).toBe('devuelta');
    expect(readableOutput(REVIEW_AGENT, back)).toBe('Devuelta: Falta el test.');
  });

  it('sólo la revisión tiene veredicto', () => {
    expect(reviewVerdict(PEON_AGENT, '{"approved": true}')).toBeNull();
    expect(reviewVerdict(REVIEW_AGENT, '{"ok": true}')).toBeNull();
  });

  it('como el host, gana el ÚLTIMO bloque ```json aunque haya llaves antes', () => {
    const output = [
      'Borrador: {"approved": false, "correction": "viejo"}',
      '```json\n{"approved": false, "correction": "primero"}\n```',
      'Después de pensarlo mejor:',
      '```json\n{\n  "approved": true\n}\n```',
    ].join('\n');

    expect(reviewVerdict(REVIEW_AGENT, output)).toBe('aprobada');
  });

  it('sin bloque, del primer { al último }', () => {
    expect(reviewVerdict(REVIEW_AGENT, 'Listo: {"approved": false, "correction": "x"} fin')).toBe('devuelta');
  });

  it('un bloque que no parsea no tapa el JSON de afuera, igual que en el host', () => {
    const output = '{"approved": true, "nota": "```json {no es json} ```"}';
    expect(reviewVerdict(REVIEW_AGENT, output)).toBe('aprobada');
    expect(reviewVerdict(REVIEW_AGENT, 'Nada\n```json\n{roto}\n```\n')).toBeNull();
  });

  it('JSON roto o prosa: el texto se muestra tal cual, sin inventar', () => {
    expect(readableOutput(ARQUITECTO_AGENT, 'Un plan en prosa.')).toBe('Un plan en prosa.');
    expect(readableOutput(ARQUITECTO_AGENT, '{"spec": "x", "tasks": [')).toBe('{"spec": "x", "tasks": [');
    expect(readableOutput(PEON_AGENT, '{"approved": true}')).toBe('{"approved": true}');
  });
});
