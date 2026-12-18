import { useCallback, useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import type { Person } from '@questionbank/contracts/staff-identity';
import { PasswordNeeded, type StaffApi } from '../session/staff-api.js';

/**
 * The page an administrator keeps people on (Track R): who has an account, which roles each holds, and giving or taking one away. Changing a role asks for the password again
 * (ADR-0067); the page asks for it when the server says so, and then asks the server again, so the person types it once for ten minutes of changes.
 */
const ROLE_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['author', 'Author'],
  ['reviewer', 'Reviewer'],
  ['content_ops', 'Content operations'],
  ['curriculum_curator', 'Curriculum curator'],
  ['exam_owner', 'Exam owner'],
  ['ops', 'Operations'],
  ['admin', 'Administrator'],
  ['learner', 'Learner'],
];
const nameOf = (role: string): string => ROLE_NAMES.find(([id]) => id === role)?.[1] ?? role;

interface Change {
  readonly kind: 'assign' | 'remove';
  readonly email: string;
  readonly role: string;
}

export function People({ api, myUserId }: { readonly api: StaffApi; readonly myUserId: string }): JSX.Element {
  const [people, setPeople] = useState<readonly Person[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [needing, setNeeding] = useState<Change | null>(null);
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('author');
  const emailId = useId();
  const roleId = useId();
  const passwordId = useId();

  const load = useCallback((): void => {
    api.people().then(setPeople, (error: unknown) => setProblem(error instanceof Error ? error.message : 'The people could not be listed.'));
  }, [api]);
  useEffect(load, [load]);

  const run = (change: Change): void => {
    setProblem(null);
    (change.kind === 'assign' ? api.assign(change.email, change.role) : api.remove(change.email, change.role)).then(
      () => {
        setNeeding(null);
        load();
      },
      (error: unknown) => {
        if (error instanceof PasswordNeeded) setNeeding(change);
        else setProblem(error instanceof Error ? error.message : 'That could not be done.');
      },
    );
  };

  const stepUp = (event: FormEvent): void => {
    event.preventDefault();
    const change = needing;
    if (change === null) return;
    api.stepUp(password).then(
      () => {
        setPassword('');
        run(change);
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : 'That password could not be checked.'),
    );
  };

  return (
    <section aria-label="People">
      {problem === null ? null : <p role="alert">{problem}</p>}
      {needing === null ? null : (
        <form onSubmit={stepUp} aria-label="Password check">
          <p>
            To {needing.kind === 'assign' ? 'give' : 'take away'} the {nameOf(needing.role).toLowerCase()} role, type your password again.
          </p>
          <label htmlFor={passwordId}>Your password</label>
          <input id={passwordId} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
          <button type="submit" className="qb-button--main">
            Go on
          </button>
        </form>
      )}
      <form
        aria-label="Give a role"
        onSubmit={(event) => {
          event.preventDefault();
          run({ kind: 'assign', email, role });
        }}
      >
        <label htmlFor={emailId}>Email of the person</label>
        <input id={emailId} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        <label htmlFor={roleId}>Role</label>
        <select id={roleId} value={role} onChange={(event) => setRole(event.target.value)}>
          {ROLE_NAMES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button type="submit">Give the role</button>
      </form>
      {people === null ? (
        problem === null ? <p role="status">Opening the list…</p> : null
      ) : (
        <table>
          <caption>Everyone with an account</caption>
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Roles</th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.userId}>
                <th scope="row">{person.email}{person.userId === myUserId ? ' (you)' : ''}</th>
                <td>
                  <ul aria-label={`Roles of ${person.email}`}>
                    {person.roles.map((held) => (
                      <li key={held}>
                        {nameOf(held)}
                        {person.userId === myUserId ? null : (
                          <button type="button" aria-label={`Take the ${nameOf(held).toLowerCase()} role from ${person.email}`} onClick={() => run({ kind: 'remove', email: person.email, role: held })}>
                            Take away
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
