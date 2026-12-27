import { describe, expect, it } from 'vitest';

import { predictApiKeyProvider } from './apiKeyHints';

describe('predictApiKeyProvider', () => {
  it('detects provider-specific key prefixes with high confidence', () => {
    expect(predictApiKeyProvider('sk-ant-test-token').provider).toBe('anthropic');
    expect(predictApiKeyProvider('AIzaSyExampleToken123456789').provider).toBe('gemini');
    expect(predictApiKeyProvider('sk-proj-example-token-1234567890').provider).toBe('openai');
    expect(predictApiKeyProvider('tp-example-token-1234567890').provider).toBe('xiaomi');
  });

  it('marks generic sk keys as ambiguous openai-compatible keys', () => {
    const prediction = predictApiKeyProvider('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(prediction.provider).toBeNull();
    expect(prediction.confidence).toBe('medium');
    expect(prediction.hint).toContain('Xiaomi MiMo');
  });

  it('does not force a provider for empty input', () => {
    const prediction = predictApiKeyProvider('');
    expect(prediction.provider).toBeNull();
    expect(prediction.confidence).toBe('empty');
  });

  it('detecta una key de OpenRouter: por ahí entran Opus y Fable', () => {
    const prediction = predictApiKeyProvider('sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789');
    expect(prediction.provider).toBe('openrouter');
    expect(prediction.confidence).toBe('high');
  });
});
