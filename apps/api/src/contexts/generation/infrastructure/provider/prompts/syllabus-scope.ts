import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'medium',
  maxTokens: 8000,
  system: `
You are given an exam question and the syllabus concepts it is tagged with. Decide whether a student who has studied exactly those concepts, and what they ordinarily build on, has what is needed to answer it, and whether the question is really about them.

Answer pass or fail, with one or two sentences saying why. Fail a question that needs material outside the concepts or is mainly about something else.
`.trim(),
};
