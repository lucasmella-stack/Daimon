import { describe, expect, it } from 'vitest';

import { detectWorkIntent } from './workIntent';

describe('qué quiere el pedido de Work: leer y contestar, o cambiar algo', () => {
  it.each([
    // La de la prueba del 21/10 que armó el equipo entero y pidió permiso para escribir.
    'Leé los archivos de wcp/mapper/, wcp/sync/ y wcp/connectors/ y explicame cómo una herramienta MCP termina convertida en una capacidad de WCP. No cambies nada.',
    '¿Dónde se clasifica una herramienta MCP?',
    'por qué falla el test de transforms?',
    'Cómo funciona el sync entre apps',
    'Explicame qué hace classifier.py',
    'decime qué archivos tocan la base de datos',
    'Revisá src/ y decime dónde se maneja el login',
    'Hacé un resumen de la arquitectura del repo',
    'Analizá el módulo de pagos sin tocar nada',
    'qué opinás de cómo está organizado el proyecto?',
    'Buscá dónde se arma el prompt de sistema',
  ])('consulta: %s', (text) => {
    expect(detectWorkIntent(text)).toBe('ask');
  });

  it.each([
    'Agregá en wcp/mapper/transforms.py una transformación to_upper y registrala en BUILTIN_TRANSFORMS.',
    'Arreglá el test que falla en transforms',
    '¿Podés arreglar el bug del login?',
    'Cambiá el color del botón a azul',
    'Implementá el endpoint de usuarios',
    'Revisá src/ y arreglá lo que encuentres',
    'renombrá suma a sumar en todo el repo',
    'Sacá el código muerto de utils.py',
    'Hacé que el login guarde la sesión',
    'Escribí tests para classifier.py',
    'actualizá las dependencias',
  ])('cambio: %s', (text) => {
    expect(detectWorkIntent(text)).toBe('change');
  });

  // 8/12: «que haga lo que se le ordene». «fijate» en Descargas armó el equipo entero y
  // propuso integrar un README; sin una orden de cambiar algo, se lee y se contesta.
  it('ante la duda es una consulta: cambia sólo lo que se le ordena', () => {
    for (const text of ['el login', '', 'fijate', 'mirá esto', 'chequealo', 'los tests fallan', 'buscame una imagen random en descargas']) {
      expect(detectWorkIntent(text), text).toBe('ask');
    }
  });

  // 17/11: «hola» en Work salió como cambio y pidió permiso para tocar archivos.
  it('un saludo o un gracias solo no es un cambio; con un pedido adentro, sí', () => {
    for (const text of ['hola', 'Hola!', 'buen día', 'gracias', 'dale, gracias', 'hola daimon, cómo va']) {
      expect(detectWorkIntent(text), text).toBe('ask');
    }
    expect(detectWorkIntent('hola, arreglá los tests')).toBe('change');
    expect(detectWorkIntent('gracias, ahora agregá el test')).toBe('change');
  });

  it('"no cambies nada" gana aunque el pedido nombre un verbo de cambio', () => {
    expect(detectWorkIntent('Decime cómo agregarías un endpoint, pero no cambies nada')).toBe('ask');
  });
});
