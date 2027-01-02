import type { CreateItemDraft, CreateSolutionDraft, SubmitQuestionForReview } from '../../content/public/index.js';
import { err, ok, type Result } from '../domain/result.js';
import type { ApplicationError } from '../application/authorization.js';
import type { ApplicationContext, ContentAuthoring } from '../application/ports.js';

/**
 * The shape of a content command handler, as far as this adapter needs it: a
 * command and a context in, a result out. Declared here rather than imported
 * because content's barrel exports commands as types and its handlers not at
 * all (ADR-0025) — and because all that is needed of one is that it can be
 * called. Content's own handlers satisfy it structurally.
 */
export interface CommandHandler<TCommand, TValue> {
  handle(command: TCommand, context: ApplicationContext): Promise<Result<TValue, ApplicationError>>;
}

/** An item as content returns it, as far as this adapter reads it: which one, and which version was just written. */
interface Drafted {
  readonly itemId: string;
  readonly versions: readonly { readonly versionId: string }[];
}

export interface ContentCommandDependencies {
  /** Content's `CreateItemDraft` handler. */
  readonly createDraft: CommandHandler<CreateItemDraft, Drafted>;
  /** Content's `CreateSolutionDraft` handler. */
  readonly createSolution: CommandHandler<CreateSolutionDraft, unknown>;
  /** Content's `SubmitQuestionForReview` handler: the question and its solution go together. */
  readonly submitForReview: CommandHandler<SubmitQuestionForReview, unknown>;
}

/**
 * The production `ContentAuthoring` (M5-25): content's own command handlers,
 * called under the caller's own context.
 *
 * **Its dependencies are injected.** It does not resolve a handler, build a
 * repository or reach for a container; the composition root hands it the three
 * handlers. That is what makes it testable without the root, and what keeps the
 * wiring where it belongs. Generation holds no capability to write a content
 * aggregate (SEC-20, F27): every write happens inside the handlers it is given,
 * under content's invariants.
 *
 * It adds nothing and decides nothing. Content's failures come back unchanged,
 * so an operator reads content's own error; the aggregate content returns is
 * reduced to the one identifier the link needs, so no content type leaks into
 * generation's results.
 */
export class ContentCommandAuthoring implements ContentAuthoring {
  readonly #deps: ContentCommandDependencies;

  constructor(deps: ContentCommandDependencies) {
    this.#deps = deps;
  }

  async createDraft(
    command: CreateItemDraft,
    context: ApplicationContext,
  ): Promise<Result<{ readonly itemId: string; readonly versionId: string }, ApplicationError>> {
    const created = await this.#deps.createDraft.handle(command, context);
    return created.ok
      ? ok({ itemId: created.value.itemId, versionId: created.value.versions[created.value.versions.length - 1]!.versionId })
      : err(created.error);
  }

  async createSolution(command: CreateSolutionDraft, context: ApplicationContext): Promise<Result<true, ApplicationError>> {
    const written = await this.#deps.createSolution.handle(command, context);
    return written.ok ? ok(true as const) : err(written.error);
  }

  async submitForReview(command: SubmitQuestionForReview, context: ApplicationContext): Promise<Result<true, ApplicationError>> {
    const submitted = await this.#deps.submitForReview.handle(command, context);
    return submitted.ok ? ok(true as const) : err(submitted.error);
  }
}
