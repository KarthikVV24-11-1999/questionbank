import { useCallback, useEffect, useId, useState, type JSX } from 'react';
import { STAFF_ROLES, type AccountChange, type Person } from '@questionbank/contracts/staff-identity';
import { PasswordCheck } from '../publish/PasswordCheck.js';
import { PasswordNeeded, type StaffApi } from '../session/staff-api.js';
import { Menu, type MenuItem } from '../shell/Menu.js';
import { AddPerson } from './AddPerson.js';
import { DeletePerson } from './DeletePerson.js';
import { EditPerson } from './EditPerson.js';
import { roleName, subjectName } from './names.js';
import { RecentChanges, day, when } from './RecentChanges.js';

type Filter = 'staff' | 'students' | 'blocked';

const isStaff = (person: Person): boolean => person.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role));
const FILTERS: ReadonlyArray<readonly [Filter, string, (person: Person) => boolean]> = [
  ['staff', 'Staff', isStaff],
  ['students', 'Students', (person) => !isStaff(person)],
  ['blocked', 'Blocked', (person) => person.disabled],
];
function statusOf(person: Person, now: Date = new Date()): string {
  if (person.disabled) return 'Blocked';
  if (!person.invited) return person.confirmed ? 'Active' : 'Not confirmed';
  const expires = person.invitationExpiresAt ?? null;
  if (expires === null) return 'Invited, not accepted yet';
  return `Invited, not accepted yet. ${new Date(expires) > now ? 'The link works until' : 'The link ran out on'} ${day(expires)}`;
}

/** Something done to one person from their row, which the server may ask the password for first. */
interface Act {
  /** What the password is asked for. */
  readonly saying: string;
  readonly done: string;
  readonly run: () => Promise<unknown>;
}

/**
 * The page an administrator keeps people on: who has an account, what each may do, and what has been changed. A person is added by invitation, and one who is here is changed
 * from their own row, never by typing an address, where a slip would fail or change somebody else.
 */
export function People({ api, myUserId, onOwnChanged }: { readonly api: StaffApi; readonly myUserId: string; readonly onOwnChanged?: () => void }): JSX.Element {
  const [people, setPeople] = useState<readonly Person[] | null>(null);
  const [changes, setChanges] = useState<readonly AccountChange[]>([]);
  const [filter, setFilter] = useState<Filter>('staff');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Person | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  const [needing, setNeeding] = useState<Act | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const searchId = useId();

  const load = useCallback((): void => {
    const failed = (error: unknown): void => setProblem(error instanceof Error ? error.message : 'The people could not be listed.');
    api.people().then(setPeople, failed);
    api.changes().then(setChanges, failed);
  }, [api]);
  useEffect(load, [load]);

  const perform = async (act: Act): Promise<void> => {
    setProblem(null);
    setDone(null);
    try {
      await act.run();
      setDone(act.done);
    } catch (error) {
      if (error instanceof PasswordNeeded) setNeeding(act);
      else setProblem(error instanceof Error ? error.message : 'That could not be done.');
    }
    load();
  };

  /** What is under "More" on a row, in the order of how often and how much: what cannot be taken back is last. */
  const menuFor = (person: Person): readonly MenuItem[] => {
    const { userId, email } = person;
    const item = (label: string, name: string, act: Act): MenuItem => ({ label, name, run: () => void perform(act) });
    const sentOr = async (sending: Promise<{ readonly sent: boolean }>): Promise<void> => {
      if (!(await sending).sent) throw new Error('The message could not be sent. Try again in a moment.');
    };
    const items: MenuItem[] = [];
    if (person.disabled) {
      items.push(item('Unblock', `Unblock ${email}`, { saying: `To let ${email} sign in again, type your password.`, done: `${email} can sign in again.`, run: () => api.unblock(userId) }));
    } else {
      if (person.invited) {
        items.push(item('Send the invitation again', `Send the invitation again to ${email}`, { saying: `To send ${email} the invitation again, type your password.`, done: `The invitation has been sent to ${email} again.`, run: () => sentOr(api.inviteAgain(userId)) }));
      }
      items.push(item('Block', `Block ${email}`, { saying: `To block ${email}, type your password.`, done: `${email} is blocked and has been signed out.`, run: () => api.block(userId) }));
      if (!person.invited) {
        items.push(
          item('Sign out everywhere', `Sign ${email} out everywhere`, { saying: `To sign ${email} out everywhere, type your password.`, done: `${email} has been signed out everywhere.`, run: () => api.signOutPerson(userId) }),
          item('Send password reset', `Send ${email} a password reset`, { saying: `To send ${email} a password reset, type your password.`, done: `A link to choose a new password has been sent to ${email}.`, run: () => sentOr(api.sendPasswordReset(userId)) }),
        );
      }
    }
    items.push({ label: 'Delete', name: `Delete ${email}`, grave: true, run: () => setDeleting(person) });
    return items;
  };

  const match = FILTERS.find(([id]) => id === filter)![2];
  const needle = search.trim().toLowerCase();
  const shown = (people ?? []).filter((person) => match(person) && person.email.toLowerCase().includes(needle));

  return (
    <section aria-label="People" className="qb-studio-stack">
      <div className="qb-inline">
        <button type="button" className="qb-button--main" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          Add a person
        </button>
      </div>
      {adding ? <AddPerson api={api} onAdded={load} /> : null}

      <div className="qb-filters">
        <div role="group" aria-label="Show" className="qb-inline">
          {FILTERS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        <label htmlFor={searchId}>
          Find by email
          <input id={searchId} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>

      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}

      {people === null ? (
        problem === null ? <p role="status">Opening the list…</p> : null
      ) : (
        <>
          <p>{shown.length === 1 ? '1 person' : `${shown.length} people`}</p>
          {shown.length === 0 ? null : (
            <table className="qb-people">
              <caption className="qb-visually-hidden">People with an account</caption>
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  <th scope="col">Roles</th>
                  <th scope="col">Subjects</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last signed in</th>
                  <th scope="col">
                    <span className="qb-visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((person) => {
                  const mine = person.userId === myUserId;
                  const menu = mine ? [] : menuFor(person);
                  return (
                    <tr key={person.userId}>
                      <th scope="row">
                        {person.email}
                        {mine ? ' (you)' : ''}
                      </th>
                      <td>{person.roles.map(roleName).join(', ')}</td>
                      <td>{(person.subjects ?? []).map(subjectName).join(', ')}</td>
                      <td>{statusOf(person)}</td>
                      <td>{person.lastSignedInAt === null ? 'Never' : when(person.lastSignedInAt)}</td>
                      <td>
                        <div className="qb-inline">
                          <button type="button" aria-label={`Edit ${person.email}`} onClick={() => setEditing(person)}>
                            Edit
                          </button>
                          {mine ? null : <Menu name={`More for ${person.email}`} items={menu} />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}

      <RecentChanges changes={changes} />

      {editing === null ? null : (
        <EditPerson
          api={api}
          person={editing}
          mine={editing.userId === myUserId}
          onClose={() => setEditing(null)}
          onSaved={(said, failed) => {
            // what the sidebar offers follows one's own roles, which were read when the page opened
            if (editing.userId === myUserId && failed === null) onOwnChanged?.();
            setEditing(null);
            setDone(failed === null ? said : null);
            setProblem(failed);
            load();
          }}
        />
      )}
      {deleting === null ? null : (
        <DeletePerson
          person={deleting}
          onClose={() => setDeleting(null)}
          onDelete={(typed) => {
            const { userId, email } = deleting;
            setDeleting(null);
            void perform({ saying: `To delete ${email}, type your password.`, done: `${email} has been deleted.`, run: () => api.deletePerson(userId, typed) });
          }}
        />
      )}
      {needing === null ? null : (
        <PasswordCheck
          saying={needing.saying}
          stepUp={api.stepUp}
          onDone={() => {
            const act = needing;
            setNeeding(null);
            void perform(act);
          }}
          onCancel={() => setNeeding(null)}
        />
      )}
    </section>
  );
}
