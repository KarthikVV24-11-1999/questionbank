import { createHash } from 'node:crypto';
import { JUDGED_CHECKS, type JudgedCheckId, type PrecheckConfig } from '../../domain/judged-checks.js';
import type { Prompt } from './prompts/prompt.js';
import { prompt as ambiguity } from './prompts/ambiguity.js';
import { prompt as answerVerification } from './prompts/answer-verification.js';
import { prompt as consistency } from './prompts/consistency.js';
import { prompt as distractors } from './prompts/distractors.js';
import { prompt as proposal } from './prompts/proposal.js';
import { prompt as safety } from './prompts/safety.js';
import { prompt as syllabusScope } from './prompts/syllabus-scope.js';

/**
 * Which model and which prompt each call runs under: the registry rows the live adapter publishes and is pinned to (AI-ARCHITECTURE §15).
 *
 * **Ids are derived from what they name** (DEC-M8-53), so publishing twice writes nothing the second time, and an edited prompt is a new version that has to pass an
 * evaluation of its own before it can be used.
 */

export const WRITER_MODEL = 'claude-opus-5-6';
export const CLASSIFIER_MODEL = 'claude-haiku-5-5';

const PROMPTS_DIRECTORY = 'apps/api/src/contexts/generation/infrastructure/provider/prompts';

export type PromptTask = 'proposal' | JudgedCheckId;

export interface CatalogueEntry {
  readonly task: PromptTask;
  readonly providerModelId: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly sourceFile: string;
  readonly contentSha256: string;
  readonly prompt: Prompt;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** A UUID (version 8, "our own bytes") that is the same for the same name. */
function derivedId(name: string): string {
  const hex = sha256(name);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function entry(task: PromptTask, file: string, providerModelId: string, prompt: Prompt): CatalogueEntry {
  const sourceFile = `${PROMPTS_DIRECTORY}/${file}.ts`;
  const contentSha256 = sha256(JSON.stringify([prompt.effort, prompt.maxTokens, prompt.system]));
  return Object.freeze({
    task,
    providerModelId,
    modelVersionId: derivedId(`model ${providerModelId}`),
    promptVersionId: derivedId(`prompt ${sourceFile} ${contentSha256}`),
    sourceFile,
    contentSha256,
    prompt,
  });
}

export const PROPOSAL_ENTRY = entry('proposal', 'proposal', WRITER_MODEL, proposal);

export const CHECK_ENTRIES: Readonly<Record<JudgedCheckId, CatalogueEntry>> = Object.freeze({
  answer_verification: entry('answer_verification', 'answer-verification', WRITER_MODEL, answerVerification),
  syllabus_scope: entry('syllabus_scope', 'syllabus-scope', CLASSIFIER_MODEL, syllabusScope),
  item_solution_key_consistency: entry('item_solution_key_consistency', 'consistency', WRITER_MODEL, consistency),
  distractor_validity: entry('distractor_validity', 'distractors', WRITER_MODEL, distractors),
  ambiguity_clarity: entry('ambiguity_clarity', 'ambiguity', CLASSIFIER_MODEL, ambiguity),
  safety_appropriateness: entry('safety_appropriateness', 'safety', CLASSIFIER_MODEL, safety),
});

export const CATALOGUE: readonly CatalogueEntry[] = Object.freeze([PROPOSAL_ENTRY, ...JUDGED_CHECKS.map((check) => CHECK_ENTRIES[check])]);

/** The registry rows each judged check runs under on a site with a live provider. */
export function cataloguePrecheckConfig(): PrecheckConfig {
  return Object.fromEntries(
    JUDGED_CHECKS.map((check) => [check, { modelVersionId: CHECK_ENTRIES[check].modelVersionId, promptVersionId: CHECK_ENTRIES[check].promptVersionId }]),
  ) as unknown as PrecheckConfig;
}
