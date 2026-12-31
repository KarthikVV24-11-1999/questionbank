import { useCallback, useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import type { Person } from '@questionbank/contracts/staff-identity';
import { PasswordNeeded, type StaffApi } from '../session/staff-api.js';
import { AddPerson } from './AddPerson.js';

/**
 * The page an administrator keeps people on: who has an account, which roles and subjects each holds, and giving or taking one away. Changing a role or a subject asks for the password
 * again (ADR-0067); the page asks for it when the server says so, and then asks the server again, so the person types it once for ten minutes of changes.
 *
 * A subject is not a role: it narrows what an author writes and a reviewer reviews, so giving either role asks which subjects, and the page gives the role and the subjects as one step.
 */
/** The five roles a small team needs, in the order it needs them, each with the one line that says what it allows. */
const OFFERED_ROLES: ReadonlyArray<readonly [string, string, string]> = [
  ['author', 'Author', 'Writes questions and their worked solutions in the subjects given, and sends them for review.'],
  ['reviewer', 'Reviewer', 'Reads questions in the subjects given, and approves them or asks for changes. Never their own.'],
  ['content_ops', 'Content operations', 'Publishes approved questions, so that students are given them.'],
  ['curriculum_curator', 'Curriculum curator', 'Keeps the syllabus, the topics every question is filed under.'],
  ['admin', 'Administrator', 'Gives and takes away roles and subjects, as on this page.'],
];
const OTHER_ROLES: ReadonlyArray<readonly [string, string]> = [
  ['exam_owner', 'Exam owner'],
  ['ops', 'Operations'],
  ['learner', 'Learner'],
];
const nameOf = (role: string): string => OFFERED_ROLES.find(([id]) => id === role)?.[1] ?? OTHER_ROLES.find(([id]) => id === role)?.[1] ?? role;

/** The subjects there are questions in, the closed list the server holds. */
export const SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ['physics', 'Physics'],
  ['chemistry', 'Chemistry'],
  ['mathematics', 'Mathematics'],
  ['biology', 'Biology'],
];
const subjectName = (subject: string): string => SUBJECTS.find(([id]) => id === subject)?.[1] ?? subject;
const NEEDS_SUBJECT = ['author', 'reviewer'];

interface Change {
  readonly kind: 'assign' | 'remove' | 'assignSubject' | 'removeSubject' | 'inviteAgain';
  readonly email: string;
  readonly value: string;
}

const describe = (change: Change): string => {
  switch (change.kind) {
    case 'assign':
      return `give the ${nameOf(change.value).toLowerCase()} role`;
    case 'remove':
      return `take away the ${nameOf(change.value).toLowerCase()} role`;
    case 'inviteAgain':
      return `send ${change.email} the invitation again`;
    case 'assignSubject':
      return `give the subject ${subjectName(change.value).toLowerCase()}`;
    default:
      return `take away the subject ${subjectName(change.value).toLowerCase()}`;
  }
};

export function People({ api, myUserId }: { readonly api: StaffApi; readonly myUserId: string }): JSX.Element {
  const [people, setPeople] = useState<readonly Person[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [needing, setNeeding] = useState<readonly Change[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('author');
  const [subjects, setSubjects] = useState<readonly string[]>([]);
  const [asking, setAsking] = useState(false);
  const emailId = useId();
  const roleId = useId();
  const passwordId = useId();

  const load = useCallback((): void => {
    api.people().then(setPeople, (error: unknown) => setProblem(error instanceof Error ? error.message : 'The people could not be listed.'));
  }, [api]);
  useEffect(load, [load]);

  const perform = (change: Change): Promise<void> => {
    switch (change.kind) {
      case 'assign':
        return api.assign(change.email, change.value);
      case 'remove':
        return api.remove(change.email, change.value);
      case 'inviteAgain':
        return api.inviteAgain(change.value).then(({ sent }) => {
          if (!sent) throw new Error('The message could not be sent. Try again in a moment.');
        });
      case 'assignSubject':
        return api.assignSubject(change.email, change.value);
      default:
        return api.removeSubject(change.email, change.value);
    }
  };

  /** Each change in turn. One that needs the password stops the rest, which wait for it. */
  const run = async (changes: readonly Change[]): Promise<void> => {
    setProblem(null);
    setDone(null);
    for (const [index, change] of changes.entries()) {
      try {
        await perform(change);
      } catch (error) {
        if (error instanceof PasswordNeeded) setNeeding(changes.slice(index));
        else setProblem(error instanceof Error ? error.message : 'That could not be done.');
        load();
        return;
      }
    }
    setNeeding(null);
    setDone(changes.length === 1 ? `Done: ${describe(changes[0] as Change)}.` : 'Done.');
    load();
  };

  const stepUp = (event: FormEvent): void => {
    event.preventDefault();
    const waiting = needing;
    if (waiting === null || asking) return;
    setAsking(true);
    api.stepUp(password).then(
      () => {
        setPassword('');
        setAsking(false);
        void run(waiting);
      },
      (error: unknown) => {
        setAsking(false);
        setProblem(error instanceof Error ? error.message : 'That password could not be checked.');
      },
    );
  };

  const needsSubject = NEEDS_SUBJECT.includes(role);
  const toggleSubject = (subject: string): void => setSubjects((held) => (held.includes(subject) ? held.filter((one) => one !== subject) : [...held, subject]));

  return (
    <section aria-label="People" className="qb-studio-stack">
      <section aria-labelledby="what-roles-allow">
        <h2 id="what-roles-allow">What each role can do</h2>
        <dl className="qb-roles">
          {OFFERED_ROLES.map(([id, label, line]) => (
            <div key={id}>
              <dt>{label}</dt>
              <dd>{line}</dd>
            </div>
          ))}
        </dl>
      </section>

      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}
      {needing === null ? null : (
        <form onSubmit={stepUp} aria-label="Password check" className="qb-card">
          <p>To {describe(needing[0] as Change)}, type your password again.</p>
          <label htmlFor={passwordId} className="qb-field">
            Your password
            <input id={passwordId} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button type="submit" className="qb-button--main" disabled={asking}>
            Go on
          </button>
        </form>
      )}

      <form
        aria-label="Give a role"
        className="qb-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (needsSubject && subjects.length === 0) {
            setProblem(`Choose at least one subject for ${nameOf(role).toLowerCase()}.`);
            return;
          }
          void run([{ kind: 'assign', email, value: role }, ...(needsSubject ? subjects.map((subject): Change => ({ kind: 'assignSubject', email, value: subject })) : [])]);
        }}
      >
        <h2>Give a role</h2>
        <label htmlFor={emailId} className="qb-field">
          Email of the person
          <input id={emailId} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label htmlFor={roleId} className="qb-field">
          Role
          <select id={roleId} value={role} onChange={(event) => setRole(event.target.value)}>
            {OFFERED_ROLES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {needsSubject ? (
          <fieldset>
            <legend>{role === 'author' ? 'Subjects they write in' : 'Subjects they review in'}</legend>
            {SUBJECTS.map(([id, label]) => (
              <label key={id} className="qb-choice">
                <input type="checkbox" checked={subjects.includes(id)} onChange={() => toggleSubject(id)} />
                {label}
              </label>
            ))}
          </fieldset>
        ) : null}
        <button type="submit">Give the role</button>
      </form>

      <AddPerson api={api} onAdded={load} />

      {people === null ? (
        problem === null ? <p role="status">Opening the list…</p> : null
      ) : (
        <table>
          <caption>Everyone with an account</caption>
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
              <th scope="col">Subjects</th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <PersonRow key={person.userId} person={person} mine={person.userId === myUserId} run={(change) => void run([change])} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function PersonRow({ person, mine, run }: { readonly person: Person; readonly mine: boolean; readonly run: (change: Change) => void }): JSX.Element {
  const held = person.subjects ?? [];
  const [chosen, setChosen] = useState('');
  const offered = SUBJECTS.filter(([id]) => !held.includes(id));
  const writesOrReviews = person.roles.some((role) => NEEDS_SUBJECT.includes(role));
  const chooseId = useId();
  // every account starts as a student; a member of staff who holds that role too loses nothing by keeping it, and taking it away is not offered
  const staff = person.roles.some((role) => role !== 'learner');
  return (
    <tr>
      <th scope="row">
        {person.email}
        {mine ? ' (you)' : ''}
        {person.invited ? (
          <>
            <span className="qb-muted"> Invited, no password yet </span>
            <button type="button" aria-label={`Send the invitation again to ${person.email}`} onClick={() => run({ kind: 'inviteAgain', email: person.email, value: person.userId })}>
              Send again
            </button>
          </>
        ) : null}
      </th>
      <td>
        <ul aria-label={`Roles of ${person.email}`} className="qb-plain">
          {person.roles.map((one) => (
            <li key={one}>
              {nameOf(one)}
              {mine || (one === 'learner' && staff) ? null : (
                <button type="button" aria-label={`Take the ${nameOf(one).toLowerCase()} role from ${person.email}`} onClick={() => run({ kind: 'remove', email: person.email, value: one })}>
                  Take away
                </button>
              )}
            </li>
          ))}
        </ul>
      </td>
      <td>
        {writesOrReviews ? (
          <>
            <ul aria-label={`Subjects of ${person.email}`} className="qb-plain">
              {held.map((subject) => (
                <li key={subject}>
                  {subjectName(subject)}
                  {mine ? null : (
                    <button type="button" aria-label={`Take the subject ${subjectName(subject).toLowerCase()} from ${person.email}`} onClick={() => run({ kind: 'removeSubject', email: person.email, value: subject })}>
                      Take away
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {mine || offered.length === 0 ? null : (
              <div className="qb-inline">
                <label htmlFor={chooseId} className="qb-visually-hidden">{`Subject to give ${person.email}`}</label>
                <select id={chooseId} value={chosen} onChange={(event) => setChosen(event.target.value)}>
                  <option value="">Choose a subject</option>
                  {offered.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={chosen === ''}
                  onClick={() => {
                    run({ kind: 'assignSubject', email: person.email, value: chosen });
                    setChosen('');
                  }}
                >
                  Give the subject
                </button>
              </div>
            )}
          </>
        ) : (
          <span className="qb-muted">None needed</span>
        )}
      </td>
    </tr>
  );
}
