import { describe, expect, it } from 'vitest';

import { isGithubVerificationUrl } from './externalBrowser';

describe('external GitHub browser guard', () => {
  it('accepts only the GitHub device verification page', () => {
    expect(isGithubVerificationUrl('https://github.com/login/device')).toBe(true);
    expect(isGithubVerificationUrl('https://github.com/login/device/')).toBe(true);
    expect(isGithubVerificationUrl('http://github.com/login/device')).toBe(false);
    expect(isGithubVerificationUrl('https://github.example/login/device')).toBe(false);
    expect(isGithubVerificationUrl('https://github.com/settings/tokens')).toBe(false);
  });
});
