import { AuthoringItemContentSchema } from '@questionbank/contracts/content-schemas';
import { describe, expect, it } from 'vitest';
import { ANSWER_FORMS } from './answer-key.js';

describe('the answer forms an author may offer', () => {
  it('are the ones scoring knows, in the contract that clients are written from', () => {
    const numeric = AuthoringItemContentSchema.shape.responseSpec.shape.spec;
    const accepted = (numeric.unwrap().shape.acceptedForms.element as unknown as { options: string[] }).options;
    expect([...accepted].sort()).toEqual([...ANSWER_FORMS].sort());
  });
});
