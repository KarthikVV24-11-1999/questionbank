import type { GenerationTariff } from '../../application/topic-ports.js';
import { CATALOGUE, PROPOSAL_ENTRY } from './catalogue.js';
import { dearestDollars, PRICES_TAKEN_ON, TOKENS_HEADROOM, TOKENS_PER_QUESTION, tokensFor } from './prices.js';

/** The versions a run uses and what it is expected to cost, from the catalogue and the price list. */
export const CATALOGUE_TARIFF: GenerationTariff = Object.freeze({
  proposal: { modelVersionId: PROPOSAL_ENTRY.modelVersionId, promptVersionId: PROPOSAL_ENTRY.promptVersionId },
  versions: [
    ...[...new Set(CATALOGUE.map((entry) => entry.modelVersionId))].map((versionId) => ({ kind: 'model' as const, versionId })),
    ...CATALOGUE.map((entry) => ({ kind: 'prompt' as const, versionId: entry.promptVersionId })),
  ],
  tokensPerQuestion: TOKENS_PER_QUESTION,
  headroomTokens: TOKENS_HEADROOM,
  pricesTakenOn: PRICES_TAKEN_ON,
  tokensFor,
  dollarsFor: dearestDollars,
});
