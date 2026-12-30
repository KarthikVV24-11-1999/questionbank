/** The order the papers list their subjects in. A subject not named here keeps the place the server gave it, after these. */
const PAPER_ORDER = ['Physics', 'Chemistry', 'Mathematics', 'Biology'];

const place = (name: string): number => {
  const at = PAPER_ORDER.indexOf(name);
  return at === -1 ? PAPER_ORDER.length : at;
};

export function inPaperOrder<T>(subjects: readonly T[], nameOf: (subject: T) => string): readonly T[] {
  return [...subjects].sort((a, b) => place(nameOf(a)) - place(nameOf(b)));
}
