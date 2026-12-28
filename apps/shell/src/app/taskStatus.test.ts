import { describe, expect, it } from 'vitest';

import { taskStatusLabel } from './taskStatus';

/**
 * En el chat se ven juntas la transcripción y la tarjeta de la corrida: la
 * misma tarea salía "listo" en una y "completado" en la otra. Un solo
 * diccionario, con las palabras que ya se ven en Código.
 */
describe('taskStatusLabel', () => {
  it('las palabras de Código para los estados que ya se veían', () => {
    expect(taskStatusLabel('completed')).toBe('listo');
    expect(taskStatusLabel('running')).toBe('trabajando…');
    expect(taskStatusLabel('failed')).toBe('falló');
    expect(taskStatusLabel('cancelled')).toBe('cancelada');
    expect(taskStatusLabel('blocked')).toBe('esperando');
  });

  it('el resto de los estados del host también tiene nombre', () => {
    expect(taskStatusLabel('queued')).toBe('en cola');
    expect(taskStatusLabel('pending')).toBe('en cola');
    // Recién mandado se leía «ready», en inglés (28/12).
    expect(taskStatusLabel('ready')).toBe('en cola');
    expect(taskStatusLabel('leased')).toBe('en cola');
    expect(taskStatusLabel('waiting_approval')).toBe('esperando aprobación');
    expect(taskStatusLabel('skipped')).toBe('omitida');
  });

  it('un estado que el shell no conoce se muestra tal cual, no como "trabajando"', () => {
    expect(taskStatusLabel('paused')).toBe('paused');
  });
});
