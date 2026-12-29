import { describe, expect, it } from 'vitest';

import { ragErrorText } from './projectsApi';

describe('ragErrorText', () => {
  it('explica en castellano los documentos que no se indexaron', () => {
    expect(ragErrorText('3 document(s) failed to index or produced no chunks: a.pdf, b.pdf, c.pdf'))
      .toBe('No se pudieron indexar 3 documentos: a.pdf, b.pdf, c.pdf');
    expect(ragErrorText('1 document(s) failed to index or produced no chunks: a.pdf')).toBe('No se pudo indexar 1 documento: a.pdf');
  });

  it('dice qué hacer cuando la GPU se queda sin memoria', () => {
    const text = ragErrorText("Cross-Encoder reranking failed for model 'BAAI/bge-reranker-v2-m3' on device 'cuda': CUDA out of memory.");
    expect(text).toMatch(/sin memoria/);
    expect(text).toMatch(/RERANKER_DEVICE=cpu/);
  });

  it('sin MonkeyGrab dice qué falta, no la dirección que no contestó', () => {
    expect(ragErrorText('MonkeyGrab service unreachable at http://127.0.0.1:5050: [Errno 111] Connection refused'))
      .toBe('Falta MonkeyGrab, que se instala aparte, o no está andando.');
  });

  it('deja tal cual lo que no conoce', () => {
    expect(ragErrorText('algo raro')).toBe('algo raro');
  });
});
