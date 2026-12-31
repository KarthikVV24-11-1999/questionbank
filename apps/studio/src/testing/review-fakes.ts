import type { AuthoringItem } from '@questionbank/contracts/content-schemas';
import { PasswordNeeded } from '../session/staff-api.js';
import type { PublishApi, ShortTopic } from '../publish/publish-api.js';
import { ClaimGone, type Claim, type Decision, type ReviewApi, type Similar, type ToReview, type Waiting } from '../review/review-api.js';
import { serverQuestion, serverSolution } from './write-fakes.js';

const version = (stem = 'A ball is dropped from rest.') => serverQuestion('in_review', stem).versions[0] as NonNullable<AuthoringItem['versions'][0]>;

export const CLAIM: Claim = { assignmentId: 'as-1', itemId: 'item-1', itemVersionId: 'ver-1', subject: 'physics', leaseExpiresAt: '2030-01-01T12:00:00.000Z' };

export function toReview(similar: readonly Similar[] = [], stem?: string): ToReview {
  const solution = serverSolution();
  return {
    claim: CLAIM,
    version: version(stem),
    solution: { ...solution, content: { ...solution.content, distractorAnalyses: [{ optionId: 'a', misconception: { schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'Forgot the ball starts at rest.', marks: [] }] }] } as never }] } },
    similar,
  };
}

/** A `ReviewApi` that holds one question, and records what it was asked. */
export function memoryReview(options: { nothing?: boolean; held?: ToReview; queue?: readonly ToReview[]; refuseDecisionWith?: Error; waiting?: Waiting | Error } = {}) {
  const calls: string[] = [];
  const decisions: Decision[] = [];
  const item = options.held ?? toReview();
  // the questions that wait, the one in hand first; deciding one takes it away, passing one over does not
  let queue = options.nothing === true ? [] : [...(options.queue ?? [item])];
  const api: ReviewApi = {
    waiting: async () => {
      if (options.waiting instanceof Error) throw options.waiting;
      return options.waiting ?? { total: queue.length, subjects: [{ subject: 'physics', waiting: queue.length, held: false, oldestSince: '2026-01-01T00:00:00.000Z' }] };
    },
    claim: async (subject, skip = []) => {
      calls.push(skip.length === 0 ? `claim ${subject}` : `claim ${subject} without ${skip.join(',')}`);
      return queue.find((one) => !skip.includes(one.claim.itemVersionId))?.claim ?? null;
    },
    read: async (claim) => (calls.push('read'), queue.find((one) => one.claim.assignmentId === claim.assignmentId) ?? item),
    decide: async (_item, decision) => {
      calls.push(`decide ${decision.outcome}`);
      if (options.refuseDecisionWith !== undefined) throw options.refuseDecisionWith;
      decisions.push(decision);
      queue = queue.filter((one) => one.claim.assignmentId !== _item.claim.assignmentId);
    },
    release: async () => void calls.push('release'),
  };
  return { api, calls, decisions };
}

export const GONE = new ClaimGone();

export function approvedQuestion(itemId: string, stem: string): AuthoringItem {
  return { ...serverQuestion('approved', stem), itemId };
}

/** A `PublishApi` over a list in memory; the first attempt can ask for the password. */
export function memoryPublish(options: { items?: AuthoringItem[]; needPassword?: boolean; refuseWith?: Error; short?: readonly ShortTopic[] | Error; live?: AuthoringItem[] } = {}) {
  let live = [...(options.live ?? [])];
  const calls: string[] = [];
  let items = [...(options.items ?? [])];
  let needPassword = options.needPassword === true;
  const api: PublishApi = {
    shortTopics: async () => {
      if (options.short instanceof Error) throw options.short;
      return options.short ?? [];
    },
    approved: async () => (calls.push('approved'), { questions: items, authors: items.map((item) => ({ itemId: item.itemId, by: 'priya@school.test' })), approvals: items.map((item) => ({ itemId: item.itemId, at: new Date(Date.now() - 2 * 3_600_000).toISOString(), by: 'ravi@school.test' })) }),
    solution: async (itemId) => (calls.push(`solution ${itemId}`), serverSolution()),
    sendBack: async (itemId, _version, reason, comment) => {
      calls.push(`sendBack ${itemId} ${reason} ${comment}`);
      items = items.filter((one) => one.itemId !== itemId);
    },
    live: async (text, offset, within) => {
      calls.push(`live ${text}|${offset}${within?.subject === undefined ? '' : `|${within.subject}`}${within?.topics === undefined ? '' : `|${within.topics.join(' ')}`}`);
      const found = live.filter((one) => JSON.stringify(one.versions.at(-1)?.stem).includes(text));
      return { questions: found.slice(offset, offset + 20), total: found.length, offset };
    },
    stop: async (itemId, reason) => act(`stop ${itemId} ${reason}`, itemId, 'suspended'),
    showAgain: async (itemId, reason) => act(`showAgain ${itemId} ${reason}`, itemId, 'published'),
    retire: async (itemId, reason) => act(`retire ${itemId} ${reason}`, itemId, 'retired'),
    publish: async (itemId) => {
      calls.push(`publish ${itemId}`);
      if (needPassword) throw new PasswordNeeded();
      if (options.refuseWith !== undefined) throw options.refuseWith;
      items = items.filter((one) => one.itemId !== itemId);
    },
  };
  function act(call: string, itemId: string, state: 'published' | 'suspended' | 'retired'): void {
    calls.push(call);
    if (needPassword) throw new PasswordNeeded();
    if (options.refuseWith !== undefined) throw options.refuseWith;
    live = live.flatMap((one) => (one.itemId !== itemId ? [one] : state === 'retired' ? [] : [{ ...one, lifecycleState: state }]));
  }
  const stepUp = async (password: string): Promise<void> => {
    calls.push(`stepUp ${password}`);
    if (password !== 'right') throw new Error('That password is not right.');
    needPassword = false;
  };
  return { api, calls, stepUp };
}
