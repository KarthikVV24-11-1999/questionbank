/** What a role and a subject are called on screen. The stored values are the server's and do not change. */
export const STAFF_CHOICES: ReadonlyArray<readonly [string, string, string]> = [
  ['author', 'Author', 'Writes questions and their worked solutions in the subjects given, and sends them for review.'],
  ['reviewer', 'Reviewer', 'Reads questions in the subjects given, and approves them or asks for changes. Never their own.'],
  ['content_ops', 'Publisher', 'Publishes approved questions, so that students are given them.'],
  ['admin', 'Administrator', 'Adds people, and gives and removes roles and subjects, as on this page.'],
];

const OTHER_NAMES: Readonly<Record<string, string>> = Object.freeze({ curriculum_curator: 'Syllabus editor', exam_owner: 'Exam owner', ops: 'Operations', learner: 'Student' });

export const roleName = (role: string): string => STAFF_CHOICES.find(([id]) => id === role)?.[1] ?? OTHER_NAMES[role] ?? role;

/** The subjects there are questions in, the closed list the server holds. */
export const SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ['physics', 'Physics'],
  ['chemistry', 'Chemistry'],
  ['mathematics', 'Mathematics'],
  ['biology', 'Biology'],
];

export const subjectName = (subject: string): string => SUBJECTS.find(([id]) => id === subject)?.[1] ?? subject;

/** The roles whose work is narrowed to subjects. */
export const NEEDS_SUBJECT: readonly string[] = ['author', 'reviewer'];
