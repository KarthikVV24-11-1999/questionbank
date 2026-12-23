import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import type { Topic } from '../write/write-api.js';

/**
 * The topics of both syllabi as the seed loads them (the JEE Main and NEET UG files), in the shape the Studio is given them: the whole of each, not a handful, because what goes wrong with
 * topics goes wrong where the two syllabi share a name.
 */
interface Node {
  readonly key: string;
  readonly displayName: string;
  readonly children?: readonly Node[];
}
interface Syllabus {
  readonly examFamily: string;
  readonly subjects: readonly { readonly subjectDomain: string; readonly root: Node }[];
}

const DATA = resolve(import.meta.dirname, '../../../../tools/seed/data');

function topicsOf(file: string): Topic[] {
  const syllabus = parse(readFileSync(resolve(DATA, file), 'utf8')) as Syllabus;
  const found: Topic[] = [];
  const walk = (node: Node, chain: readonly string[], subject: string): void => {
    for (const child of node.children ?? []) {
      const path = [...chain, child.displayName];
      found.push({ conceptIdentityId: `${syllabus.examFamily}:${child.key}`, taxonomyVersionId: `tv-${syllabus.examFamily}`, name: child.displayName, path: path.join(' › '), subject, exam: syllabus.examFamily });
      walk(child, path, subject);
    }
  };
  for (const one of syllabus.subjects) walk(one.root, [one.root.displayName], one.subjectDomain);
  return found;
}

export const JEE_TOPICS: readonly Topic[] = topicsOf('jee-main-2026.taxonomy.yaml');
export const NEET_TOPICS: readonly Topic[] = topicsOf('neet-ug-2026.taxonomy.yaml');
export const BOTH_SYLLABI: readonly Topic[] = [...JEE_TOPICS, ...NEET_TOPICS];
