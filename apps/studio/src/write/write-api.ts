import { z } from 'zod';
import { ApiProblemError, type ApiClient } from '@questionbank/contracts/client';
import { AuthoringItemSchema, AuthoringMyQuestionsPageSchema, AuthoringSolutionForQuestionSchema, AuthoringUnfinishedQuestionsPageSchema, type AuthoringItem, type AuthoringMyQuestion, type AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { DISAGREEMENT, blankDraft, toItemContent, toSolutionContent, type WriteDraft } from './write-model.js';

/**
 * What the Write and My questions screens ask of the server. Every refusal is turned into a sentence here, once, so that no screen shows a code, a rule number or an identifier, and the
 * words the server sends are never read: they are written for a log, and name things (a person's id, a rule) that a teacher must not be shown.
 */
export interface Topic {
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
  readonly name: string;
  /** Where it sits, as words: "Physics › Mechanics". */
  readonly path: string;
  /** The subject whose branch it is under, when the branch's name is one of ours. */
  readonly subject: string | null;
  /** The exam whose syllabus it is in, as its family is called: "JEE", "NEET". Both syllabi use many of the same names. */
  readonly exam: string;
}

export interface Kept {
  readonly itemId: string;
  readonly itemVersionId: string;
  /** Absent when the question was kept and its solution was not; the page says so and the next save writes it. */
  readonly solutionId: string | null;
  readonly problem: string | null;
}

export interface Unfinished {
  readonly unfinishedId: string;
  /** The question it is a change to, where the account already holds one. */
  readonly itemId: string | null;
  readonly draft: WriteDraft;
  readonly updatedAt: string;
}

export interface OpenedQuestion {
  readonly item: AuthoringItem;
  readonly solution: AuthoringSolutionForQuestion | null;
}

export interface WriteApi {
  topics(): Promise<readonly Topic[]>;
  open(itemId: string): Promise<OpenedQuestion>;
  /** Keeps the question and its solution: written the first time, mended in place after that. Never a new version. */
  keep(draft: WriteDraft): Promise<Kept>;
  /** Keeps a half-written page in the account, under the id the page gave it. */
  keepUnfinished(draft: WriteDraft & { readonly unfinishedId: string }): Promise<void>;
  /** The half-written pages of the person signed in, newest first. */
  unfinished(): Promise<readonly Unfinished[]>;
  discardUnfinished(unfinishedId: string): Promise<void>;
  send(itemId: string): Promise<void>;
  withdraw(itemId: string): Promise<void>;
  /** Deletes a draft for good; the server refuses anything past a draft. */
  remove(itemId: string): Promise<void>;
  /** Takes a question that was sent back or not accepted off this list; nothing is deleted. */
  removeFromList(itemId: string): Promise<void>;
  mine(userId: string): Promise<readonly AuthoringMyQuestion[]>;
}

/** The question was saved somewhere else after this page read it: the page offers the choice it already has between the two copies. */
export class StaleSave extends Error {
  constructor() {
    super('The question changed while you were editing it.');
    this.name = 'StaleSave';
  }
}

const BY_REASON: Readonly<Record<string, string>> = Object.freeze({
  SOLUTION_DISAGREES_WITH_KEY: DISAGREEMENT,
  SOLUTION_REQUIRED: 'The question needs its worked solution before it can be sent.',
  OUT_OF_SUBJECT_SCOPE: 'You can write only in the subjects an administrator has given you.',
  NOT_THE_OWNER: 'This question is another teacher\'s.',
  ITEM_NOT_FOUND: 'That question could not be found.',
  REVIEW_ALREADY_BEGUN: 'A reviewer has already started on it, so it cannot be taken back now.',
  NOT_SENT_BACK: 'It has changed since this list was read, so it was not removed.',
});

/** Where the server found a broken equation, as the page names the place. */
function whereWords(location: string | undefined): string {
  const option = /^options\.(\d+)$/u.exec(location ?? '');
  if (option !== null) return `option ${Number(option[1]) + 1}`;
  const step = /^solution\.steps\.(\d+)$/u.exec(location ?? '');
  if (step !== null) return `step ${Number(step[1]) + 1} of the solution`;
  return 'the question';
}

export function said(error: unknown): Error {
  if (error instanceof ApiProblemError) {
    const { status, reason } = error.problem;
    if (reason === 'STALE_REVISION') return new StaleSave();
    if (reason === 'EQUATION_UNREADABLE') return new Error(`An equation in ${whereWords((error.problem as { location?: string }).location)} cannot be drawn, so the question was not sent. Fix it where it is marked, then send it again.`);
    if (reason !== undefined && reason in BY_REASON) return new Error(BY_REASON[reason]);
    if (status === 401) return new Error('You have been signed out. Sign in again, and nothing you wrote here is lost.');
    if (status === 403) return new Error('You are not allowed to do that.');
    if (status === 404) return new Error('That question could not be found.');
    if (status === 409 || status === 412) return new Error('The question changed while you were editing it. Open it again from My questions.');
    if (status === 429) return new Error('Too many tries. Wait a minute, then try again.');
    if (status === 503) return new Error('The service is busy. Try again in a moment.');
    if (status === 400 || status === 422) return new Error('That could not be done with the question as it is. Check each part of it, then try again.');
  }
  return new Error('The Studio could not reach the service. Check your connection; what you wrote is kept on this computer.');
}

const KeptItem = AuthoringItemSchema;
const Written = z.object({ solutionId: z.string() }).passthrough();
/** The server answers both lists as plain arrays, whatever the contract says of them. */
const Exams = z.array(z.object({ code: z.string() }).passthrough());
const Versions = z.array(z.object({ taxonomyVersionId: z.string(), state: z.string(), academicYear: z.string() }).passthrough());
const Nodes = z
  .object({
    taxonomyVersionId: z.string(),
    nodes: z.array(z.object({ conceptNodeId: z.string(), conceptIdentityId: z.string(), parentNodeId: z.string().nullable(), displayName: z.string() }).passthrough()),
  })
  .passthrough();

const SUBJECT_NAMES = ['physics', 'chemistry', 'mathematics', 'biology'];

export function createWriteApi(client: ApiClient, newKey: () => string = () => crypto.randomUUID()): WriteApi {
  const call = <T>(options: Parameters<ApiClient['request']>[0] & { responseSchema: z.ZodType<T> }): Promise<T> => client.request(options).then((value) => value as T, (error: unknown) => Promise.reject(said(error)));

  /** The revision of each question as this page last read or wrote it, which every save says it started from. */
  const revisions = new Map<string, number>();
  const noted = (item: { readonly itemId: string; readonly revision?: number | undefined }): void => {
    if (item.revision !== undefined) revisions.set(item.itemId, item.revision);
  };

  return {
    async topics() {
      const exams = await call({ path: '/v1/exams', responseSchema: Exams });
      const found: Topic[] = [];
      const seenVersions = new Set<string>();
      // A syllabus belongs to a family of exams ("JEE"), not to one exam ("JEE_MAIN"), and nothing links the two but the name: so each exam is asked for under its whole code and under the word before the first underscore
      const families = [...new Set(exams.flatMap((exam) => [exam.code, exam.code.split('_')[0] ?? exam.code]))];
      for (const family of families) {
        const versions = await call({ path: '/v1/taxonomy-versions', query: { examFamily: family }, responseSchema: Versions });
        const published = versions.filter((version) => version.state === 'published').sort((a, b) => b.academicYear.localeCompare(a.academicYear))[0];
        if (published === undefined) continue;
        // an exam and its family can both be asked for and both answer with the same syllabus: it is listed once
        if (seenVersions.has(published.taxonomyVersionId)) continue;
        seenVersions.add(published.taxonomyVersionId);
        const detail = await call({ path: `/v1/taxonomy-versions/${published.taxonomyVersionId}`, responseSchema: Nodes });
        const byNode = new Map(detail.nodes.map((node) => [node.conceptNodeId, node]));
        for (const node of detail.nodes) {
          if (node.parentNodeId === null) continue;
          const chain: string[] = [];
          for (let at: typeof node | undefined = node; at !== undefined; at = at.parentNodeId === null ? undefined : byNode.get(at.parentNodeId)) chain.unshift(at.displayName);
          const root = chain[0]?.toLowerCase() ?? '';
          found.push({
            conceptIdentityId: node.conceptIdentityId,
            taxonomyVersionId: detail.taxonomyVersionId,
            name: node.displayName,
            path: chain.join(' › '),
            subject: SUBJECT_NAMES.includes(root) ? root : null,
            exam: family.split('_')[0] ?? family,
          });
        }
      }
      return found;
    },

    async open(itemId) {
      const item = await call({ path: `/v1/authoring/items/${itemId}`, responseSchema: KeptItem });
      noted(item);
      const versionId = item.versions.at(-1)?.versionId ?? '';
      // a question kept without its solution has none to open: that is an answer, not a failure
      const solution = await client.request({ path: `/v1/authoring/items/${itemId}/versions/${versionId}/solution`, responseSchema: AuthoringSolutionForQuestionSchema }).catch((error: unknown) => (error instanceof ApiProblemError && error.problem.status === 404 ? null : Promise.reject(said(error))));
      return { item, solution };
    },

    async keep(draft) {
      const subject = draft.subject;
      let itemId = draft.itemId;
      let versionId: string;
      if (itemId === null) {
        const created = await call({ method: 'POST', path: '/v1/authoring/items', body: { itemType: draft.kind, content: toItemContent(draft), ...(subject === '' ? {} : { subject }) }, responseSchema: KeptItem });
        itemId = created.itemId;
        noted(created);
        versionId = created.versions.at(-1)?.versionId ?? '';
      } else {
        const updated = await call({ method: 'PATCH', path: `/v1/authoring/items/${itemId}`, body: { content: toItemContent(draft), idempotencyKey: newKey(), ...(revisions.has(itemId) ? { basedOnRevision: revisions.get(itemId) } : {}) }, responseSchema: KeptItem });
        noted(updated);
        versionId = updated.versions.at(-1)?.versionId ?? '';
      }
      try {
        const content = toSolutionContent(draft);
        const solutionSubject = subject === '' ? (draft.subject || 'physics') : subject;
        const written =
          draft.solutionId === null
            ? await call({ method: 'POST', path: '/v1/authoring/solutions', body: { itemId, targetItemVersionId: versionId, subject: solutionSubject, content }, responseSchema: Written })
            : await call({ method: 'PATCH', path: `/v1/authoring/solutions/${draft.solutionId}`, body: { subject: solutionSubject, content, idempotencyKey: newKey() }, responseSchema: Written });
        return { itemId, itemVersionId: versionId, solutionId: written.solutionId, problem: null };
      } catch (error) {
        return { itemId, itemVersionId: versionId, solutionId: draft.solutionId, problem: error instanceof Error ? error.message : 'The solution could not be kept.' };
      }
    },

    async keepUnfinished(draft) {
      await call({ method: 'PUT', path: `/v1/authoring/unfinished-questions/${draft.unfinishedId}`, body: { draft, ...(draft.itemId === null ? {} : { itemId: draft.itemId }) }, responseSchema: z.unknown() });
    },

    async unfinished() {
      const page = await call({ path: '/v1/authoring/unfinished-questions', responseSchema: AuthoringUnfinishedQuestionsPageSchema });
      // whatever a kept page lacks is what a blank one has, so that a page kept by an earlier build still opens
      return page.questions.map((one) => ({ unfinishedId: one.unfinishedId, itemId: one.itemId ?? null, updatedAt: one.updatedAt, draft: { ...blankDraft(), ...(one.draft as Partial<WriteDraft>), unfinishedId: one.unfinishedId } }));
    },

    async discardUnfinished(unfinishedId) {
      await call({ method: 'DELETE', path: `/v1/authoring/unfinished-questions/${unfinishedId}`, responseSchema: z.unknown() });
    },

    async send(itemId) {
      await call({ method: 'POST', path: `/v1/authoring/questions/${itemId}/review-submission`, responseSchema: z.object({}).passthrough() });
    },

    async withdraw(itemId) {
      await call({ method: 'DELETE', path: `/v1/authoring/items/${itemId}/review-submission`, responseSchema: z.object({}).passthrough() });
    },

    async remove(itemId) {
      await call({ method: 'DELETE', path: `/v1/authoring/items/${itemId}`, body: { justification: 'Deleted by its author from My questions.' }, responseSchema: z.unknown() });
    },

    async removeFromList(itemId) {
      await call({ method: 'POST', path: `/v1/authoring/questions/${itemId}/removal`, responseSchema: z.unknown() });
    },

    async mine(userId) {
      const page = await call({ path: '/v1/authoring/questions', query: { authorId: userId }, responseSchema: AuthoringMyQuestionsPageSchema });
      return page.questions;
    },
  };
}
