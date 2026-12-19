/**
 * What a client is sent of an item or a solution that a command has just changed. The domain object carries who wrote each version as a principal with the roles they held, and a
 * version counter for the store; a read sends neither (a role set is how a client would start making its own authorization decisions), so a write must not either. Both
 * are turned into what a read sends: the author's identifier, and nothing the contract does not name.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function presentToClient(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value['versions'])) return value;
  const versions = value['versions'];
  if (!versions.every((version) => isRecord(version) && isRecord(version['authoredBy']))) return value;
  const { aggregateVersion: _store, ...rest } = value;
  return {
    ...rest,
    versions: versions.map((version) => {
      const { authoredBy, ...others } = version as Record<string, unknown> & { authoredBy: { id: string } };
      return { ...others, authoredById: authoredBy.id };
    }),
  };
}
