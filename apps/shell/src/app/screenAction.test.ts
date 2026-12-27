import { describe, expect, it } from 'vitest';

import { asksToSearchTheWeb, detectScreenAction } from './screenAction';

describe('lo que se le dice a la pantallita: ¿es una orden de hacer algo en la pantalla?', () => {
  it.each([
    'arreglá esto',
    'Cerrá esta pestaña',
    'escribí hola acá',
    'hacé clic en guardar',
    'Completá este formulario con mis datos',
    'poné el volumen al máximo',
    'cambiá el color a azul',
    'borrá este archivo',
    'mandale este mensaje',
    'apretá el botón de enviar',
    'copiá esto y pegalo en el chat',
    'guardá el documento',
    'abrí la configuración',
    'tocá acá',
    '¿podés cerrar esta ventana?',
  ])('orden: %s', (text) => {
    expect(detectScreenAction(text)).toBe(true);
  });

  it.each([
    '¿qué es esto?',
    'contame qué hace este botón',
    'explicame este error',
    'hola',
    'esto está mal?',
    'qué opinás de este diseño',
    '¿por qué se ve así?',
    'mirá esto',
    '',
  ])('charla: %s', (text) => {
    expect(detectScreenAction(text)).toBe(false);
  });

  // 18/12: «hacé un clic en el fondo» iba a la charla, que contestaba que no podía tocar nada.
  it.each([
    'Hacé un clic en una parte vacía del escritorio',
    'hacé doble clic en la carpeta',
    'dale clic al botón azul',
    'dale un click a aceptar',
  ])('clic con otras palabras: %s', (text) => {
    expect(detectScreenAction(text)).toBe(true);
  });

  it.each(['dale, gracias', '¿qué hace un clic derecho acá?', 'no hagas un clic en eso'])(
    'nombra el clic sin pedirlo: %s',
    (text) => {
      expect(detectScreenAction(text)).toBe(false);
    },
  );

  it('ante la duda no es una orden: en la pantallita lo normal es charlar', () => {
    expect(detectScreenAction('el botón de guardar')).toBe(false);
  });

  // Revisión final: frases que nombran una acción sin pedirla movían el mouse.
  it.each([
    'explicame cómo cerrar esta pestaña',
    '¿qué hace el botón guardar?',
    'el botón guardar no anda',
    'contame cómo copiar esto',
    '¿para qué sirve el botón copiar?',
    'no hagas clic en guardar',
    'no cierres esta pestaña',
    'decime cómo borrar esto',
    '¿cómo abrir la configuración?',
    '¿borrar este archivo es seguro?',
  ])('nombra una acción sin pedirla: %s', (text) => {
    expect(detectScreenAction(text)).toBe(false);
  });

  it.each(['¿me podrías guardar el documento?', 'tocá el botón guardar', 'arreglá esto que no anda'])(
    'sigue siendo una orden: %s',
    (text) => {
      expect(detectScreenAction(text)).toBe(true);
    },
  );

  // 2/11: con Alt+Z se pidió buscar en internet y fue al chat, que armó una página de memoria.
  it.each([
    'buscá en internet dónde vacunarse del VPH en Valencia y mostrámelo',
    'buscalo en Google y mostrame',
    '¿podés buscar en internet el horario del museo?',
    'averiguá en la web cuánto sale el pasaje',
  ])('buscar en internet es una orden: %s', (text) => {
    expect(detectScreenAction(text)).toBe(true);
  });

  it.each([
    'buscá en mis notas lo de ayer',
    'buscame un ejemplo de esto',
    '¿qué buscar en Google para esto?',
    'no toques nada, buscalo en internet',
  ])('buscar sin decir internet, o preguntando, no mueve el mouse: %s', (text) => {
    expect(detectScreenAction(text)).toBe(false);
  });

  it('"no toques nada" gana aunque nombre una acción', () => {
    expect(detectScreenAction('¿cómo cerraría esta pestaña? no toques nada')).toBe(false);
  });
});

describe('lo que se escribe en el chat: ¿pide buscar en internet?', () => {
  it.each(['buscá en internet el precio del dólar hoy', 'googleá el horario del museo'])('sí: %s', (text) => {
    expect(asksToSearchTheWeb(text)).toBe(true);
  });

  it.each([
    'cerrá esta pestaña',
    'buscame un ejemplo de esto',
    '¿qué buscar en Google para esto?',
    'no toques nada, buscalo en internet',
  ])('no: %s', (text) => {
    expect(asksToSearchTheWeb(text)).toBe(false);
  });
});
