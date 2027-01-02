/**
 * The shape each reply is held to by the provider's structured output. The provider takes no bounds on numbers or lengths, so those are checked when the
 * reply is read.
 */
type Schema = Readonly<Record<string, unknown>>;

const text = { type: 'string' } as const;
const object = (properties: Readonly<Record<string, unknown>>): Schema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const list = (items: unknown): Schema => ({ type: 'array', items });

export const CHOICE_PROPOSAL_SCHEMA = object({
  stem: text,
  options: list(object({ text, mistake: { type: 'string', description: 'The mistake that leads a student to this option; empty for the right one.' } })),
  correctOption: { type: 'integer', enum: [1, 2, 3, 4] },
  solutionSteps: list(text),
  confidence: { type: 'number' },
});

export const NUMERIC_PROPOSAL_SCHEMA = object({
  stem: text,
  answer: { type: 'string', description: 'The number alone, in decimal or scientific notation such as 1.6e-19.' },
  unit: { type: 'string', description: 'Empty when the answer has no unit.' },
  tolerance: { type: 'string', description: 'How far from the answer is still right, as a number; empty when the answer is exact.' },
  solutionSteps: list(text),
  confidence: { type: 'number' },
});

export const VERDICT_SCHEMA = object({ outcome: { type: 'string', enum: ['pass', 'fail'] }, rationale: text });
export const ONE_ANSWER_SCHEMA = object({ answer: text });
export const SEVERAL_ANSWERS_SCHEMA = object({ answer: list(text) });
