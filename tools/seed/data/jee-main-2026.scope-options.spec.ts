import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inSyllabusOrder, type ScopeNodeView } from '../../../apps/api/src/contexts/curriculum/application/queries/learner-queries.js';
import { subjectsAndChapters } from '../../../apps/api/src/contexts/learning/application/handlers/profile-handlers.js';
import { parseTaxonomyFile, type TaxonomyFileConcept } from '../taxonomy-loader.js';

/**
 * What the learner's coverage step is given for the seeded JEE Main syllabus: Curriculum's nodes in the order it hands them over, and what Learning then offers of them. The screen once showed 608
 * checkboxes with every subject, then every chapter of every subject, then every topic, in one alphabetical run.
 */
const contents = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'jee-main-2026.taxonomy.yaml'), 'utf8');

function seededNodes(): ScopeNodeView[] {
  const parsed = parseTaxonomyFile(contents);
  if (!parsed.ok) throw new Error('the dataset does not parse');
  const nodes: ScopeNodeView[] = [];
  const walk = (concept: TaxonomyFileConcept, parent: string | null, depth: number): void => {
    nodes.push({ nodeId: concept.key, conceptIdentityId: concept.key, parentNodeId: parent, displayName: concept.displayName, depth });
    for (const child of concept.children ?? []) walk(child, concept.key, depth + 1);
  };
  for (const subject of parsed.file.subjects) walk(subject.root, null, 0);
  return nodes;
}

/** A fixed shuffle, so that the order asked for is the function's and not the file's. */
const shuffled = (nodes: ScopeNodeView[]): ScopeNodeView[] => [...nodes].sort((a, b) => (hash(a.nodeId) < hash(b.nodeId) ? -1 : 1));
const hash = (text: string): number => [...text].reduce((total, character) => (total * 31 + character.charCodeAt(0)) % 1_000_003, 7);

describe('the seeded JEE Main syllabus, as the coverage step is given it', () => {
  const all = seededNodes();
  const ordered = inSyllabusOrder(shuffled(all));
  const offered = subjectsAndChapters(ordered);

  it('is the syllabus of the report: 608 nodes, subjects at the top and topics at the bottom', () => {
    expect(all).toHaveLength(608);
    expect(new Set(all.map((node) => node.depth))).toEqual(new Set([0, 1, 2]));
    expect(ordered).toHaveLength(608);
  });

  it('lists each chapter after its own subject and before the next subject, and each topic under its chapter', () => {
    const subjectIndexes = ordered.flatMap((node, index) => (node.depth === 0 ? [index] : []));
    expect(subjectIndexes).toHaveLength(3);
    let subject = ordered[0]!;
    let chapter: ScopeNodeView | null = null;
    expect(subject.depth).toBe(0);
    for (const node of ordered.slice(1)) {
      if (node.depth === 0) {
        subject = node;
        chapter = null;
      } else if (node.depth === 1) {
        expect(node.parentNodeId, node.displayName).toBe(subject.nodeId);
        chapter = node;
      } else {
        expect(node.parentNodeId, node.displayName).toBe(chapter?.nodeId);
      }
    }
  });

  it('offers subjects and chapters only, none of the 608 as a topic, and keeps the order it was given', () => {
    expect(offered.every((node) => node.depth <= 1)).toBe(true);
    expect(offered.some((node) => node.depth === 2)).toBe(false);
    expect(offered.filter((node) => node.depth === 0)).toHaveLength(3);
    expect(offered.filter((node) => node.depth === 1).length).toBeGreaterThan(30);
    expect(offered).toEqual(ordered.filter((node) => node.depth <= 1));
    for (const [index, node] of offered.entries()) {
      if (node.depth === 1) expect(offered.slice(0, index).findLast((earlier) => earlier.depth === 0)?.nodeId, node.displayName).toBe(node.parentNodeId);
    }
  });
});
