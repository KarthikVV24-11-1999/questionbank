import type {
  DeliveryItemView,
  DeliverySolutionView,
  GetPublishedItemVersion,
  GetPublishedSolution,
  ListPublishedCatalogue,
  PublishedCatalogueView,
} from '../../content/public/index.js';
import type { ConceptPrerequisiteView, GetConceptPrerequisites, GetTaxonomyVersion, TaxonomyVersionDetailView } from '../../curriculum/public/index.js';
import { err, ok, type Result } from '../domain/result.js';
import { applicationError, type ApplicationError } from '../application/authorization.js';
import type { ApplicationContext, GroundingExcerpt } from '../application/ports.js';
import type { Topic, TopicSource } from '../application/topic-ports.js';
import type { CommandHandler } from './content-command-authoring.js';
import { asWords } from './provider/authored-body.js';

export const PUBLISHED_SHOWN = 5;
export const REASONS_SHOWN = 10;

export interface TopicSourceDependencies {
  readonly taxonomyVersion: CommandHandler<GetTaxonomyVersion, TaxonomyVersionDetailView>;
  readonly prerequisites: CommandHandler<GetConceptPrerequisites, ConceptPrerequisiteView>;
  readonly catalogue: CommandHandler<ListPublishedCatalogue, PublishedCatalogueView>;
  readonly itemVersion: CommandHandler<GetPublishedItemVersion, DeliveryItemView>;
  readonly solution: CommandHandler<GetPublishedSolution, DeliverySolutionView>;
  readonly rejectionReasons: (conceptIdentityId: string, limit: number) => Promise<readonly string[]>;
  /** Who reads the material. Only reads are made under it. */
  readonly reader: ApplicationContext['principal'];
}

/** The subjects content files questions under, by the name of a syllabus's top branch. */
const SUBJECTS: Readonly<Record<string, string>> = { physics: 'physics', chemistry: 'chemistry', mathematics: 'mathematics', biology: 'biology', botany: 'biology', zoology: 'biology' };

/** Up to `count` of them, taking one of each difficulty and kind in turn before a second of any. */
export function forVariety<Entry extends { readonly difficultyBand: string; readonly itemType: string }>(entries: readonly Entry[], count: number): readonly Entry[] {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = `${entry.difficultyBand}/${entry.itemType}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const chosen: Entry[] = [];
  for (let round = 0; chosen.length < Math.min(count, entries.length); round += 1) {
    for (const key of [...groups.keys()].sort()) {
      const entry = groups.get(key)![round];
      if (entry !== undefined && chosen.length < count) chosen.push(entry);
    }
  }
  return chosen;
}

/**
 * The material for a topic, read through curriculum's and content's own queries: where it sits in the syllabus, what it builds on, a few published questions on it
 * with their solutions, and why earlier drafts on it were turned down.
 */
export class PublishedTopicSource implements TopicSource {
  constructor(private readonly deps: TopicSourceDependencies) {}

  async find(taxonomyVersionId: string, conceptIdentityId: string, context: ApplicationContext): Promise<Result<Topic, ApplicationError>> {
    const loaded = await this.deps.taxonomyVersion.handle({ taxonomyVersionId }, context);
    if (!loaded.ok) return err(loaded.error);
    const node = loaded.value.nodes.find((candidate) => candidate.conceptIdentityId === conceptIdentityId);
    if (loaded.value.state !== 'published' || node === undefined) {
      return err(applicationError('Validation', 'TOPIC_NOT_IN_SYLLABUS', 'choose a topic from a syllabus that is in force', 'conceptIdentityId'));
    }
    const byId = new Map(loaded.value.nodes.map((candidate) => [candidate.conceptNodeId, candidate]));
    const path: string[] = [];
    for (let at: typeof node | undefined = node; at !== undefined; at = at.parentNodeId === null ? undefined : byId.get(at.parentNodeId)) path.unshift(at.displayName);
    const subject = SUBJECTS[path[0]!.toLowerCase()];
    if (subject === undefined) {
      return err(applicationError('Validation', 'TOPIC_SUBJECT_UNKNOWN', `questions cannot be filed under ${path[0]!}`, 'conceptIdentityId'));
    }
    return ok({ taxonomyVersionId, conceptIdentityId, name: node.displayName, path, subject });
  }

  async material(topic: Topic): Promise<Result<readonly GroundingExcerpt[], ApplicationError>> {
    const context: ApplicationContext = { principal: this.deps.reader, correlationId: `generation-material-${topic.conceptIdentityId}` };
    const { taxonomyVersionId, conceptIdentityId } = topic;

    const loaded = await this.deps.taxonomyVersion.handle({ taxonomyVersionId }, context);
    if (!loaded.ok) return err(loaded.error);
    const node = loaded.value.nodes.find((candidate) => candidate.conceptIdentityId === conceptIdentityId);
    const parts = loaded.value.nodes.filter((candidate) => candidate.parentNodeId === node?.conceptNodeId).map((candidate) => candidate.displayName);
    const excerpts: GroundingExcerpt[] = [
      {
        sourceId: 'syllabus',
        text: [`Topic: ${topic.name}`, `Where it sits: ${topic.path.join(' > ')}`, ...(parts.length === 0 ? [] : [`The syllabus lists under it: ${parts.join('; ')}`])].join('\n'),
      },
    ];

    const needs = await this.deps.prerequisites.handle({ taxonomyVersionId, conceptIdentityId }, context);
    if (!needs.ok) return err(needs.error);
    const names = needs.value.requires.flatMap((required) => {
      const found = loaded.value.nodes.find((candidate) => candidate.conceptIdentityId === required.conceptIdentityId);
      return found === undefined ? [] : [found.displayName];
    });
    if (names.length > 0) excerpts.push({ sourceId: 'builds-on', text: `The topic builds on: ${names.join('; ')}` });

    const published = await this.deps.catalogue.handle({ conceptIdentityIds: [conceptIdentityId], limit: 100 }, context);
    if (!published.ok) return err(published.error);
    // a question that leans on a passage cannot be shown without it
    const alone = published.value.entries.filter((entry) => entry.stimulusVersionId === undefined);
    for (const [index, entry] of forVariety(alone, PUBLISHED_SHOWN).entries()) {
      const question = await this.deps.itemVersion.handle({ itemVersionId: entry.itemVersionId }, context);
      const solution = await this.deps.solution.handle({ itemVersionId: entry.itemVersionId, depth: 'basic' }, context);
      // one that has been withdrawn since it was listed is simply not shown
      if (!question.ok || !solution.ok) continue;
      excerpts.push({
        sourceId: `published-${index + 1}`,
        text: JSON.stringify(
          asWords({
            kind: question.value.itemType,
            difficulty: entry.difficultyBand,
            question: question.value.stem,
            ...(question.value.options === undefined ? {} : { options: question.value.options.map((option) => option.body) }),
            solution: solution.value.steps.map((step) => step.body),
          }),
        ),
      });
    }

    const reasons = await this.deps.rejectionReasons(conceptIdentityId, REASONS_SHOWN);
    if (reasons.length > 0) {
      excerpts.push({ sourceId: 'turned-down', text: `Do not produce these. Earlier drafts on this topic were turned down because:\n${reasons.map((reason) => `- ${reason}`).join('\n')}` });
    }
    return ok(excerpts);
  }
}
