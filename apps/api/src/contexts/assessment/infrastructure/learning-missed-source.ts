import { err, ok, type Result } from '../domain/result.js';
import { applicationError, type ApplicationError } from '../application/authorization.js';
import type { ApplicationContext, MissedQuestionSource } from '../application/ports.js';

/** Learning's handler arrives through the composition seam and is called with the learner's own context, as the scope read is; nothing here imports learning. */
export type MissedQuestionsHandler = {
  handle(query: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly itemVersionIds: readonly string[] }, ApplicationError>>;
};

export class LearningMissedSource implements MissedQuestionSource {
  constructor(private readonly learning: MissedQuestionsHandler) {}

  async missedItemVersions(context: ApplicationContext): Promise<Result<readonly string[], ApplicationError>> {
    const answer = await this.learning.handle({}, context);
    if (!answer.ok) return err(applicationError(answer.error.kind, answer.error.code, answer.error.message));
    return ok(Object.freeze([...answer.value.itemVersionIds]));
  }
}
