import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'xhigh',
  maxTokens: 24000,
  system: `
You are given an exam question, its marked answer and its worked solution. Check that the three agree and that each is right: the solution's reasoning holds step by step, it reaches the marked answer, and the marked answer is what the question actually asks for, with the right unit.

Answer pass or fail, with one or two sentences saying why. Fail on any wrong step, even when the final answer happens to be right.
`.trim(),
};
