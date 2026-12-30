import { ROLES } from '../../../../platform/auth/roles.js';
import { err, ok, type Result } from '../../domain/result.js';
import { authorize, policy, type ApplicationError } from '../authorization.js';
import type { ApplicationContext, MissedResponseReader } from '../ports.js';

/**
 * `GetMissedQuestions` — the item versions the caller last answered wrongly, so that practice can bring those back first. Identifiers only: no answer, no count, no state.
 *
 * **The learner is the caller.** There is no learner parameter, so there is no way to ask about someone else.
 */
export const GET_MISSED_QUESTIONS_POLICY = policy('GetMissedQuestions', [ROLES.learner]);

export interface MissedQuestions {
  readonly itemVersionIds: readonly string[];
}

export class GetMissedQuestionsHandler {
  readonly name = 'GetMissedQuestions';
  readonly policy = GET_MISSED_QUESTIONS_POLICY;

  constructor(private readonly deps: { readonly missed: MissedResponseReader }) {}

  async handle(_query: Record<string, never>, context: ApplicationContext): Promise<Result<MissedQuestions, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const found = await this.deps.missed.lastAnsweredWrongly(context.principal.id);
    if (!found.ok) return err(found.error);
    return ok(Object.freeze({ itemVersionIds: Object.freeze([...found.value]) }));
  }
}
