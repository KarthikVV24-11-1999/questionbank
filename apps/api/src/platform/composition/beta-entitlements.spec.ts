import { describe, expect, it } from 'vitest';
import { BETA_GRANTED_CAPABILITIES, BetaEntitlements } from './beta-entitlements.js';

describe('the beta grants the full solution depth to every learner, and nothing else (DEC-M8-40)', () => {
  it('allows SOLUTION_DEPTH_FULL to any principal', async () => {
    const beta = new BetaEntitlements();
    expect(await beta.allows({ id: 'one-learner' }, 'SOLUTION_DEPTH_FULL')).toBe(true);
    expect(await beta.allows({ id: 'another' }, 'SOLUTION_DEPTH_FULL')).toBe(true);
  });

  it('refuses a capability it was not told about, so the next feature is a decision and not a side effect', async () => {
    expect(await new BetaEntitlements().allows({ id: 'one-learner' }, 'SOMETHING_ELSE')).toBe(false);
    expect([...BETA_GRANTED_CAPABILITIES]).toEqual(['SOLUTION_DEPTH_FULL']);
  });
});
