/** A caller that asks for the right answer of a question without the handler that writes the check first. */
export async function reveal(judge: { correctAnswerOf(slot: unknown, context: unknown): Promise<unknown> }, slot: unknown, context: unknown) {
  return judge.correctAnswerOf(slot, context);
}
