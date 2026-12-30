import { useCallback, useEffect, useState } from 'react';
import type { Destination } from './navigation.js';

/**
 * How many wait for review and for publication, for the sidebar. Read for the screens this person is offered, again each time they change screen; a screen that reads its own list says
 * the number it saw. A count that cannot be read is left as it was: the sidebar is never a place for an error.
 */
export function useWaitingCounts(
  shown: string | null,
  offered: readonly Destination[],
  waiting: () => Promise<{ readonly total: number }>,
  approved: () => Promise<{ readonly questions: readonly unknown[] }>,
): readonly [Readonly<Record<string, number>>, (destinationId: string, total: number) => void] {
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});
  const set = useCallback((destinationId: string, total: number) => setCounts((was) => (was[destinationId] === total ? was : { ...was, [destinationId]: total })), []);
  const reviews = offered.some((destination) => destination.id === 'review-queue');
  const publishes = offered.some((destination) => destination.id === 'publish');

  useEffect(() => {
    if (reviews) void waiting().then((found) => set('review-queue', found.total), () => undefined);
    if (publishes) void approved().then((found) => set('publish', found.questions.length), () => undefined);
  }, [shown, reviews, publishes, waiting, approved, set]);

  return [counts, set];
}
