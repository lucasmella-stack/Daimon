import { describe, expect, it } from 'vitest';

import { windowFromSearch } from './windowKind';

describe('windowFromSearch', () => {
  it('distingue la principal, la pantallita y la ventana de una sesión', () => {
    expect(windowFromSearch('')).toEqual({ kind: 'main' });
    expect(windowFromSearch('?window=screen')).toEqual({ kind: 'screen' });
    expect(windowFromSearch('?window=session&session=ses_1')).toEqual({ kind: 'session', sessionId: 'ses_1' });
  });

  it('una ventana de sesión sin sesión es la principal', () => {
    expect(windowFromSearch('?window=session')).toEqual({ kind: 'main' });
    expect(windowFromSearch('?window=session&session=')).toEqual({ kind: 'main' });
  });
});
