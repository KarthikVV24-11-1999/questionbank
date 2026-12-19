import { describe, expect, it } from 'vitest';
import { presentToClient } from './present.js';

describe('what a client is sent of what a command changed', () => {
  const version = (extra = {}) => ({ versionId: 'v1', authoredBy: { kind: 'human', id: 'u1', roleContext: ['author', 'subject:physics'] }, ...extra });

  it('names the author by identifier and sends no role set and no store counter', () => {
    const sent = presentToClient({ itemId: 'i1', aggregateVersion: 4, versions: [version()] }) as { aggregateVersion?: number; versions: Array<Record<string, unknown>> };
    expect(sent.aggregateVersion).toBeUndefined();
    expect(sent.versions).toEqual([{ versionId: 'v1', authoredById: 'u1' }]);
    expect(JSON.stringify(sent)).not.toContain('roleContext');
  });

  it('names the reviewer of a claim by identifier, and sends no role set', () => {
    const claim = { assignmentId: 'a1', itemId: 'i1', reviewer: { kind: 'human', id: 'r1', roleContext: ['reviewer'] }, state: 'claimed' };
    expect(presentToClient(claim)).toEqual({ assignmentId: 'a1', itemId: 'i1', reviewerId: 'r1', state: 'claimed' });
  });

  it('leaves alone anything that is not a list of authored versions', () => {
    const other = { items: [1], aggregateVersion: 2 };
    expect(presentToClient(other)).toBe(other);
    const read = { versions: [{ versionId: 'v1', authoredById: 'u1' }] };
    expect(presentToClient(read)).toBe(read);
    expect(presentToClient(null)).toBeNull();
    expect(presentToClient([version()])).toEqual([version()]);
  });
});
