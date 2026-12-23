/**
 * What a client is sent of an item or a solution that a command has just changed. The domain object carries who wrote each version as a principal with the roles they held, and a
 * version counter for the store; a read sends neither (a role set is how a client would start making its own authorization decisions), so a write must not either. Both
 * are turned into what a read sends: the author's identifier, and nothing the contract does not name.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A review assignment holds its reviewer as a principal; a client is told who by identifier, as the contract says. */
function presentAssignment(value: Record<string, unknown>): unknown {
  const { reviewer, ...rest } = value;
  return { ...rest, reviewerId: (reviewer as { id: string }).id };
}

export function presentToClient(value: unknown): unknown {
  if (isRecord(value) && typeof value['assignmentId'] === 'string' && isRecord(value['reviewer']) && typeof value['reviewer']['id'] === 'string') return presentAssignment(value);
  if (!isRecord(value) || !Array.isArray(value['versions'])) return value;
  const versions = value['versions'];
  if (!versions.every((version) => isRecord(version) && isRecord(version['authoredBy']))) return value;
  const { aggregateVersion, ...rest } = value;
  return {
    ...rest,
    // only a question has a revision to save from; a solution is saved by its own route and the contract does not name one
    ...(typeof aggregateVersion === 'number' && typeof value['itemType'] === 'string' ? { revision: aggregateVersion } : {}),
    versions: versions.map((version) => {
      const { authoredBy, ...others } = version as Record<string, unknown> & { authoredBy: { id: string } };
      return { ...others, authoredById: authoredBy.id };
    }),
  };
}
