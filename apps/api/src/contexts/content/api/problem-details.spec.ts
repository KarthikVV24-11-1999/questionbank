import { describe, expect, it } from 'vitest';
import { toProblemDetails } from './problem-details.js';

describe('the problem a refusal is sent as', () => {
  it('carries the specific refusal, so that a client can say it in its own words rather than read the server\'s', () => {
    const problem = toProblemDetails({ kind: 'RuleViolation', code: 'SOLUTION_DISAGREES_WITH_KEY', message: 'the solution says b' } as never, 'c-1');
    expect(problem).toMatchObject({ code: 'RuleViolation', reason: 'SOLUTION_DISAGREES_WITH_KEY' });
  });

  it('adds nothing when the refusal is only its kind', () => {
    const problem = toProblemDetails({ kind: 'NotFound', code: 'NotFound', message: 'x' } as never, 'c-1');
    expect(problem).not.toHaveProperty('reason');
  });
});
