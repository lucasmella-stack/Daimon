import { describe, expect, it } from 'vitest';

import { pwaOriginOrNull, resolveServiceUrl } from './endpointResolve';

const base = {
  backendHost: '',
  port: 8080,
  pwaOrigin: null,
  fallback: 'http://localhost:8080',
  allowOrigin: true,
} as const;

describe('resolveServiceUrl', () => {
  it('build-time env wins over everything', () => {
    expect(
      resolveServiceUrl({ ...base, env: 'http://env-host:9000', backendHost: 'http://pc.ts.net', pwaOrigin: 'http://daimon.localhost' }),
    ).toBe('http://env-host:9000');
  });

  it('backend host derives host:port when set', () => {
    expect(resolveServiceUrl({ ...base, backendHost: 'http://pc.ts.net', port: 7869 }))
      .toBe('http://pc.ts.net:7869');
  });

  it('backend host appends the path suffix (LLM /v1)', () => {
    expect(resolveServiceUrl({ ...base, backendHost: 'http://pc.ts.net', port: 8000, pathSuffix: '/v1' }))
      .toBe('http://pc.ts.net:8000/v1');
  });

  it('falls to the PWA origin when allowed and no override', () => {
    expect(resolveServiceUrl({ ...base, pwaOrigin: 'http://daimon.localhost' }))
      .toBe('http://daimon.localhost');
  });

  it('ignores the PWA origin when allowOrigin is false (LLM)', () => {
    expect(resolveServiceUrl({ ...base, pwaOrigin: 'http://daimon.localhost', allowOrigin: false, fallback: 'http://localhost:8000/v1' }))
      .toBe('http://localhost:8000/v1');
  });

  it('backend host beats the PWA origin', () => {
    expect(resolveServiceUrl({ ...base, backendHost: 'http://pc.ts.net', port: 8080, pwaOrigin: 'http://daimon.localhost' }))
      .toBe('http://pc.ts.net:8080');
  });

  it('falls back to localhost when nothing matches', () => {
    expect(resolveServiceUrl({ ...base })).toBe('http://localhost:8080');
  });
});

describe('pwaOriginOrNull', () => {
  it('returns the origin on daimon.localhost', () => {
    expect(pwaOriginOrNull({ hostname: 'daimon.localhost', port: '80', origin: 'http://daimon.localhost' }))
      .toBe('http://daimon.localhost');
  });

  it('returns the origin on the vite dev port 5173', () => {
    expect(pwaOriginOrNull({ hostname: 'localhost', port: '5173', origin: 'http://localhost:5173' }))
      .toBe('http://localhost:5173');
  });

  it('returns the origin on the launcher preview port 5273', () => {
    expect(pwaOriginOrNull({ hostname: 'localhost', port: '5273', origin: 'http://localhost:5273' }))
      .toBe('http://localhost:5273');
  });

  it('returns null on an unrelated host', () => {
    expect(pwaOriginOrNull({ hostname: 'example.com', port: '443', origin: 'https://example.com' })).toBeNull();
  });

  it('returns null when there is no window', () => {
    expect(pwaOriginOrNull(undefined)).toBeNull();
  });
});
