import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'xhigh',
  maxTokens: 32000,
  system: `
You are given an exam question without its answer. Solve it yourself from first principles.

For a multiple choice question, answer with the optionId of the option that is right, or every right optionId when the question allows several. If no option is right, answer with the word none.
For a numeric question, answer with the number alone, in the unit given, with at least three significant figures unless it is exact.

Do not guess what the setter intended. Answer what the question as written gives.
`.trim(),
};
