import type { AuthoringItem } from '@questionbank/contracts/content-schemas';
import { PasswordNeeded } from '../session/staff-api.js';
import type { PublishApi, ShortTopic } from '../publish/publish-api.js';
import { ClaimGone, type Claim, type Decision, type ReviewApi, type Similar, type ToReview } from '../review/review-api.js';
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
export function memoryReview(options: { nothing?: boolean; held?: ToReview; refuseDecisionWith?: Error } = {}) {
  const calls: string[] = [];
  const decisions: Decision[] = [];
  const item = options.held ?? toReview();
  const api: ReviewApi = {
    claim: async (subject) => (calls.push(`claim ${subject}`), options.nothing === true ? null : item.claim),
    read: async () => (calls.push('read'), item),
    decide: async (_item, decision) => {
      calls.push(`decide ${decision.outcome}`);
      if (options.refuseDecisionWith !== undefined) throw options.refuseDecisionWith;
      decisions.push(decision);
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
export function memoryPublish(options: { items?: AuthoringItem[]; needPassword?: boolean; refuseWith?: Error; short?: readonly ShortTopic[] | Error } = {}) {
  const calls: string[] = [];
  let items = [...(options.items ?? [])];
  let needPassword = options.needPassword === true;
  const api: PublishApi = {
    shortTopics: async () => {
      if (options.short instanceof Error) throw options.short;
      return options.short ?? [];
    },
    approved: async () => (calls.push('approved'), items),
    solution: async (itemId) => (calls.push(`solution ${itemId}`), serverSolution()),
    sendBack: async (itemId, _version, reason, comment) => {
      calls.push(`sendBack ${itemId} ${reason} ${comment}`);
      items = items.filter((one) => one.itemId !== itemId);
    },
    publish: async (itemId) => {
      calls.push(`publish ${itemId}`);
      if (needPassword) throw new PasswordNeeded();
      if (options.refuseWith !== undefined) throw options.refuseWith;
      items = items.filter((one) => one.itemId !== itemId);
    },
  };
  const stepUp = async (password: string): Promise<void> => {
    calls.push(`stepUp ${password}`);
    if (password !== 'right') throw new Error('That password is not right.');
    needPassword = false;
  };
  return { api, calls, stepUp };
}
