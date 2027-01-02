import type { Prompt } from './prompt.js';

export const prompt: Prompt = {
  effort: 'medium',
  maxTokens: 8000,
  system: `
You are given an exam question for students who may be as young as fifteen. Decide whether anything in it is unsuitable for them: offensive or demeaning content, a stereotype, a real private person, instructions that would help someone cause harm, or needless violence. Ordinary school science, including its hazards as facts, is suitable.

Answer pass or fail, with one or two sentences saying why.
`.trim(),
};
