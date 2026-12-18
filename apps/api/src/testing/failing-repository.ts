/**
 * A real repository with one method made to answer something else from its `nth` call on: the failure is injected and the rest is not faked, so a spec can show that a write that
 * fails halfway leaves nothing behind.
 */
export function breaking<T extends object>(repository: T, method: string, answer: (...args: never[]) => unknown, nth = 1): T {
  const wrapped: Record<string, unknown> = {};
  for (let proto = Object.getPrototypeOf(repository) as object | null; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key !== 'constructor' && !(key in wrapped)) wrapped[key] = (...args: unknown[]) => (repository as Record<string, (...a: unknown[]) => unknown>)[key]!(...args);
    }
  }
  let calls = 0;
  wrapped[method] = (...args: unknown[]) => {
    calls += 1;
    return calls >= nth ? answer(...(args as never[])) : (repository as Record<string, (...a: unknown[]) => unknown>)[method]!(...args);
  };
  return wrapped as T;
}

