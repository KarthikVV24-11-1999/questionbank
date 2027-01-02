import { describe, expect, it } from 'vitest';
import { AnthropicProvider } from '../infrastructure/provider/anthropic-provider.js';
import { liveGeneration } from './composition.js';

describe('what a site with and without a provider key is composed with', () => {
  it('with none, no provider and nothing to check with, so the refusing one stays', () => {
    expect(liveGeneration(undefined)).toEqual({});
  });

  it('with one, the live adapter and a configuration for the judged checks', () => {
    const live = liveGeneration('not-a-real-key');
    expect(live.provider).toBeInstanceOf(AnthropicProvider);
    expect(live.precheckConfig).toBeDefined();
  });
});
