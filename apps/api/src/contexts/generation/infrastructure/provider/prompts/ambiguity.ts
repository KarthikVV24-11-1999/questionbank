import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'medium',
  maxTokens: 8000,
  system: `
You are given an exam question as a student would read it. Decide whether a well prepared student could read it more than one way: missing information, undefined symbols, unstated assumptions that change the answer, or unclear wording.

Answer pass or fail, with one or two sentences saying why.
`.trim(),
};
