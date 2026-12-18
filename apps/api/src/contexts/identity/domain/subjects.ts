/**
 * (DEC-M8-43) The subjects a person can be given to write or review in: the closed list the exam's papers are made of. It is a list because a subject is compared as text by the content
 * policies, so a word nobody meant (`phyisics`) would be a scope that matches nothing and would look like a working one. The database holds the same list.
 */
export const SUBJECTS: readonly string[] = Object.freeze(['physics', 'chemistry', 'mathematics', 'biology']);

export const isSubject = (value: unknown): value is string => typeof value === 'string' && SUBJECTS.includes(value);

/** How a subject reaches a policy: as an entry beside the roles, which content reads as a scope (`subject:physics`). */
export const SUBJECT_ENTRY_PREFIX = 'subject:';
