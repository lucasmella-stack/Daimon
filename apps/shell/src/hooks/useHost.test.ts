import { describe, expect, it } from 'vitest';

import { normalizeCloudStatus } from './useHost';

describe('normalizeCloudStatus', () => {
  it('maps /v1/cloud snake_case fields to frontend cloud status', () => {
    expect(
      normalizeCloudStatus({
        configured: true,
        backend: 'litellm',
        provider: 'zhipu',
        base_url: 'https://api.z.ai/api/paas/v4',
        model: 'glm-5.2',
        key_configured: true,
        max_tokens_param: 'max_tokens',
      }),
    ).toEqual({
      configured: true,
      backend: 'litellm',
      provider: 'zhipu',
      baseUrl: 'https://api.z.ai/api/paas/v4',
      model: 'glm-5.2',
      keyConfigured: true,
      maxTokensParam: 'max_tokens',
    });
  });
});
