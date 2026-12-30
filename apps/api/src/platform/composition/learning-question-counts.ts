import type { ContentForAssessment } from '../../contexts/content/public/composition.js';
import { ROLES } from '../auth/roles.js';

/**
 * How many published questions each topic has, for Learning's list of topics that are short of them. A question counts for every topic it is tagged with, as practice offers it for any
 * of them. Read from content's catalogue as the system, and only counts leave.
 */
const PAGE = 200;
const SYSTEM = { kind: 'system', id: '00000000-0000-4000-8000-0000000000f7', roleContext: [ROLES.system] } as const;

export class CataloguedQuestionCounts {
  constructor(private readonly content: Pick<ContentForAssessment, 'listCatalogue'>) {}

  async publishedByConcept(conceptIdentityIds: readonly string[], context: { readonly correlationId: string }) {
    const items = new Map(conceptIdentityIds.map((id) => [id, new Set<string>()]));
    let cursor: string | undefined;
    do {
      const page = await this.content.listCatalogue.handle({ conceptIdentityIds, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) }, { principal: SYSTEM, correlationId: context.correlationId });
      if (!page.ok) return { ok: false as const, error: Object.freeze({ kind: 'Unavailable' as const, code: 'SOURCE_UNAVAILABLE', message: `content could not be read: ${page.error.code}` }) };
      for (const entry of page.value.entries) for (const concept of entry.conceptIdentityIds) items.get(concept)?.add(entry.itemId);
      cursor = page.value.nextCursor;
    } while (cursor !== undefined);
    return { ok: true as const, value: new Map([...items].map(([concept, found]) => [concept, found.size])) as ReadonlyMap<string, number> };
  }
}
