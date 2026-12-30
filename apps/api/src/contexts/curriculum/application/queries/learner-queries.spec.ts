import { describe, expect, it } from 'vitest';
import { inSyllabusOrder, type ScopeNodeView } from './learner-queries.js';

const node = (nodeId: string, parentNodeId: string | null, displayName: string, depth: number): ScopeNodeView => ({ nodeId, conceptIdentityId: `topic-${nodeId}`, parentNodeId, displayName, depth });

describe('the nodes a learner picks from, walked as a tree', () => {
  const physics = node('p', null, 'Physics', 0);
  const mechanics = node('pm', 'p', 'Mechanics', 1);
  const kinematics = node('pmk', 'pm', 'Kinematics', 2);
  const optics = node('po', 'p', 'Optics', 1);
  const chemistry = node('c', null, 'Chemistry', 0);
  const bonding = node('cb', 'c', 'Bonding', 1);

  it('puts each node after its parent and its own children before the next sibling, whatever order they arrive in', () => {
    const ids = (nodes: ScopeNodeView[]) => inSyllabusOrder(nodes).map((entry) => entry.nodeId);
    const expected = ['c', 'cb', 'p', 'pm', 'pmk', 'po'];
    expect(ids([physics, mechanics, kinematics, optics, chemistry, bonding])).toEqual(expected);
    expect(ids([kinematics, bonding, optics, chemistry, mechanics, physics])).toEqual(expected);
  });

  it('orders siblings by name and then by identifier, so two nodes of one name are always in one order', () => {
    const twin = (id: string) => node(id, 'p', 'Waves', 1);
    expect(inSyllabusOrder([physics, twin('b'), twin('a'), optics]).map((entry) => entry.nodeId)).toEqual(['p', 'po', 'a', 'b']);
    expect(inSyllabusOrder([twin('a'), twin('b'), physics, optics]).map((entry) => entry.nodeId)).toEqual(['p', 'po', 'a', 'b']);
  });

  it('keeps every node it was given: one whose parent is not among them is listed as a root, not dropped', () => {
    const orphan = node('x', 'missing', 'Orphan', 1);
    expect(inSyllabusOrder([physics, orphan]).map((entry) => entry.nodeId).sort()).toEqual(['p', 'x']);
  });

  it('is empty for nothing', () => {
    expect(inSyllabusOrder([])).toEqual([]);
  });
});
