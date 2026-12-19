import type { AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import type { ServerItem, ServerQuestion } from '../write/wire.js';
import type { Kept, Topic, WriteApi } from '../write/write-api.js';
import { SolutionDisagrees } from '../write/write-api.js';
import { toItemContent, toSolutionContent, solutionDisagrees, type WriteDraft } from '../write/write-model.js';

export const TOPICS: readonly Topic[] = [
  { conceptIdentityId: 'c-mech', taxonomyVersionId: 'tv-1', name: 'Mechanics', path: 'Physics › Mechanics', subject: 'physics' },
  { conceptIdentityId: 'c-kin', taxonomyVersionId: 'tv-1', name: 'Kinematics', path: 'Physics › Mechanics › Kinematics', subject: 'physics' },
  { conceptIdentityId: 'c-org', taxonomyVersionId: 'tv-1', name: 'Organic chemistry', path: 'Chemistry › Organic chemistry', subject: 'chemistry' },
];

/** A `WriteApi` that holds its questions in memory, as the server does: written once, mended in place, sent and taken back. */
export function memoryWrite(options: { failKeeping?: () => boolean; refuseSendingAs?: Error; items?: ServerQuestion[]; opened?: { item: ServerItem; solution: AuthoringSolutionForQuestion | null } } = {}) {
  const calls: string[] = [];
  const kept: WriteDraft[] = [];
  const mine: ServerQuestion[] = [...(options.items ?? [])];
  const api: WriteApi = {
    topics: async () => (calls.push('topics'), TOPICS),
    open: async (itemId) => {
      calls.push(`open ${itemId}`);
      if (options.opened === undefined) throw new Error('That question could not be found.');
      return options.opened;
    },
    keep: async (draft): Promise<Kept> => {
      if (options.failKeeping?.() === true) {
        calls.push('keep failed');
        throw new Error('The Studio could not reach the service. Check your connection; what you wrote is kept on this computer.');
      }
      calls.push(draft.itemId === null ? 'create' : `mend ${draft.itemId}`);
      // what the server would hold: the content must be buildable, which is the page's job to guarantee
      toItemContent(draft);
      toSolutionContent(draft);
      kept.push(draft);
      return { itemId: draft.itemId ?? 'item-1', itemVersionId: 'ver-1', solutionId: draft.solutionId ?? 'sol-1', problem: null };
    },
    send: async (itemId) => {
      calls.push(`send ${itemId}`);
      if (options.refuseSendingAs !== undefined) throw options.refuseSendingAs;
      if (kept.length > 0 && solutionDisagrees(kept[kept.length - 1] as WriteDraft)) throw new SolutionDisagrees();
    },
    withdraw: async (itemId) => {
      calls.push(`withdraw ${itemId}`);
      const entry = mine.find((one) => one.question.itemId === itemId);
      if (entry === undefined) throw new Error('That question could not be found.');
    },
    mine: async () => (calls.push('mine'), mine),
  };
  return { api, calls, kept, mine };
}

/** A storage that is not the browser's, so that a spec can look at what was kept on the computer and carry it to a second page. */
export function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { readonly held: Map<string, string> } {
  const held = new Map<string, string>();
  return { held, getItem: (key) => held.get(key) ?? null, setItem: (key, value) => void held.set(key, value), removeItem: (key) => void held.delete(key) };
}

const paragraph = (value: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }] });

/** A question as the server holds it, in the state given, with four options and the second one right. */
export function serverQuestion(lifecycleState: ServerItem['lifecycleState'], stem = 'A ball is dropped from rest.'): ServerItem {
  return {
    itemId: 'item-1',
    itemType: 'SINGLE_CORRECT_MCQ',
    lifecycleState,
    authoringSubject: 'physics',
    versions: [
      {
        versionId: 'ver-1',
        versionNo: 1,
        itemType: 'SINGLE_CORRECT_MCQ',
        stem: paragraph(stem) as never,
        responseSpec: { itemType: 'SINGLE_CORRECT_MCQ', options: ['a', 'b', 'c', 'd'].map((optionId, index) => ({ optionId, ordinal: index + 1, body: paragraph(`Answer ${index + 1}`) as never })), correctOptionId: 'b' },
        taxonomyTags: [{ conceptIdentityId: 'c-kin', taxonomyVersionId: 'tv-1', weight: 1, isPrimary: true }],
        difficultyEstimate: 'moderate',
        provenance: { sourceType: 'original' },
        licensing: { status: 'owned' },
        authoredBy: { kind: 'human', id: 'u-1', roleContext: ['author'] },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  } as ServerItem;
}

export function serverSolution(): AuthoringSolutionForQuestion {
  return { solutionId: 'sol-1', itemVersionId: 'ver-1', lifecycleState: 'draft', versionId: 'sv-1', content: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' }, steps: [{ ordinal: 1, body: paragraph('Use v = gt.') as never, conceptRefs: [] }], distractorAnalyses: [] } };
}

export function myQuestion(lifecycleState: ServerItem['lifecycleState'], comment?: ServerQuestion['latestComment'], itemId = 'item-1', stem?: string): ServerQuestion {
  return { question: { ...serverQuestion(lifecycleState, stem), itemId }, ...(comment === undefined ? {} : { latestComment: comment }) };
}

export const REVIEWER_SAID = { outcome: 'request_changes', reasonCode: 'AMBIGUOUS_STEM', justification: 'Make the second line clearer.', decidedAt: '2026-01-02T00:00:00.000Z' } as ServerQuestion['latestComment'];
