import { describe, expect, it } from 'vitest';
import { orderForPractice, type PracticeCandidate } from './practice-order.js';

const topic = (conceptIdentityId: string, over: Partial<PracticeCandidate> = {}): PracticeCandidate => ({ conceptIdentityId, escalated: false, answered: 1, wrong: 0, lastWrongAt: null, confidence: 0.5, ...over });
const AT = '2026-12-01T10:00:00.000Z';
const LATER = '2026-12-02T10:00:00.000Z';

describe('which topic to work on first', () => {
  it('puts a topic got wrong before one little is known about', () => {
    expect(orderForPractice([topic('right-once', { confidence: 0.01 }), topic('wrong-once', { wrong: 1, lastWrongAt: AT, confidence: 0.9 })])).toEqual(['wrong-once', 'right-once']);
  });

  it('goes by the share wrong, not the number', () => {
    expect(orderForPractice([topic('three-of-ten', { answered: 10, wrong: 3, lastWrongAt: LATER }), topic('one-of-two', { answered: 2, wrong: 1, lastWrongAt: AT })])).toEqual(['one-of-two', 'three-of-ten']);
  });

  it('takes the more lately wrong of two equal shares', () => {
    expect(orderForPractice([topic('a', { wrong: 1, lastWrongAt: AT }), topic('b', { wrong: 1, lastWrongAt: LATER })])).toEqual(['b', 'a']);
  });

  it('uses confidence only to break a tie', () => {
    expect(orderForPractice([topic('sure', { confidence: 0.8 }), topic('unsure', { confidence: 0.2 })])).toEqual(['unsure', 'sure']);
  });

  it('keeps what the review schedule escalated above all of it', () => {
    expect(orderForPractice([topic('all-wrong', { wrong: 1, lastWrongAt: LATER }), topic('escalated', { escalated: true })])).toEqual(['escalated', 'all-wrong']);
  });
});
