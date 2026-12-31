import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, policy, type ApplicationError } from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import type { ApplicationContext, Clock, UnfinishedQuestion, UnfinishedQuestions } from '../ports.js';
import { ROLES } from '../../../../platform/auth/roles.js';

/**
 * A half-written question, kept in the account so that it is not lost with the computer it was typed on. It belongs to the person signed in and to nobody else: the author is the principal and is never
 * sent, so there is no one else's to ask for. It is not audited, as nothing in it is content yet and it is written as the person types.
 */
export const SAVE_UNFINISHED_POLICY = policy('SaveUnfinishedQuestion', [ROLES.author, ROLES.contentOps]);
export const LIST_UNFINISHED_POLICY = policy('ListUnfinishedQuestions', [ROLES.author, ROLES.contentOps]);
export const DISCARD_UNFINISHED_POLICY = policy('DiscardUnfinishedQuestion', [ROLES.author, ROLES.contentOps]);

export interface UnfinishedDependencies {
  readonly unfinished: UnfinishedQuestions;
  readonly clock: Clock;
}

export class SaveUnfinishedQuestionHandler implements Handler<{ readonly unfinishedId: string; readonly itemId?: string | undefined; readonly draft: Readonly<Record<string, unknown>> }, true> {
  readonly name = 'SaveUnfinishedQuestion';
  readonly policy = SAVE_UNFINISHED_POLICY;

  constructor(private readonly deps: UnfinishedDependencies) {}

  async handle(command: { readonly unfinishedId: string; readonly itemId?: string | undefined; readonly draft: Readonly<Record<string, unknown>> }, context: ApplicationContext): Promise<Result<true, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const saved = await this.deps.unfinished.save({ unfinishedId: command.unfinishedId, authorId: context.principal.id, ...(command.itemId === undefined ? {} : { itemId: command.itemId }), draft: command.draft, updatedAt: this.deps.clock.now() });
    return saved ? ok(true) : err(applicationError('NotFound', 'UNFINISHED_NOT_FOUND', 'there is no such unfinished question', 'unfinishedId'));
  }
}

export class ListUnfinishedQuestionsHandler implements Handler<Record<string, never>, { readonly questions: readonly Omit<UnfinishedQuestion, 'authorId'>[] }> {
  readonly name = 'ListUnfinishedQuestions';
  readonly policy = LIST_UNFINISHED_POLICY;

  constructor(private readonly deps: UnfinishedDependencies) {}

  async handle(_query: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly questions: readonly Omit<UnfinishedQuestion, 'authorId'>[] }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const found = await this.deps.unfinished.list(context.principal.id);
    return ok({ questions: found.map(({ authorId: _own, ...rest }) => rest) });
  }
}

export class DiscardUnfinishedQuestionHandler implements Handler<{ readonly unfinishedId: string }, true> {
  readonly name = 'DiscardUnfinishedQuestion';
  readonly policy = DISCARD_UNFINISHED_POLICY;

  constructor(private readonly deps: UnfinishedDependencies) {}

  async handle(command: { readonly unfinishedId: string }, context: ApplicationContext): Promise<Result<true, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    await this.deps.unfinished.discard(command.unfinishedId, context.principal.id);
    return ok(true);
  }
}
