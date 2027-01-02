import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'xhigh',
  maxTokens: 24000,
  system: `
You are given a multiple choice question with its marked answer. Judge the other options. Each must be clearly wrong, different from the others in meaning and not only in wording, and plausible enough that a student who makes a specific mistake would choose it.

Answer pass or fail, with one or two sentences saying why. Fail when a wrong option can be defended as right, when two options say the same thing, or when an option can be ruled out without knowing the subject.
`.trim(),
};
