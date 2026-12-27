import { describe, expect, it } from 'vitest';

import { repeatsDaimon } from './transcriptFilters';

const DAIMON = 'No te entendí bien con «Alén». ¿Me lo repetís más despacio?';

describe('repeatsDaimon: el micrófono devolvió la voz de Daimon', () => {
  it.each(['No te entiendes.', 'no te entendí bien', '¿Me lo repites más despacio?'])('reconoce «%s»', (heard) => {
    expect(repeatsDaimon(heard, DAIMON)).toBe(true);
  });

  it.each(['pará', 'no', 'no te', 'quiero que me busques un video', 'dejá, no importa'])('deja pasar «%s»', (heard) => {
    expect(repeatsDaimon(heard, DAIMON)).toBe(false);
  });

  it('sin nada dicho por Daimon no hay eco', () => {
    expect(repeatsDaimon('no te entendí bien', '')).toBe(false);
  });
});
