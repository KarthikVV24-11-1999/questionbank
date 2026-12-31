import { useId, useState, type FormEvent, type JSX } from 'react';
import { STAFF_ROLES, type Person } from '@questionbank/contracts/staff-identity';
import { Dialog } from '../shell/Dialog.js';

/** Deleting cannot be taken back, so it says what goes and what stays, and waits for the address to be typed. */
export function DeletePerson({ person, onDelete, onClose }: { readonly person: Person; readonly onDelete: (typed: string) => void; readonly onClose: () => void }): JSX.Element {
  const [typed, setTyped] = useState('');
  const field = useId();
  const matches = typed.trim().toLowerCase() === person.email.toLowerCase();
  const staff = person.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (matches) onDelete(typed);
  };

  return (
    <Dialog label={`Delete ${person.email}`} onClose={onClose}>
      <form onSubmit={submit}>
        <h2>Delete {person.email}?</h2>
        <p>Their account, password and sign-ins are removed, and anything they practised as a student. This cannot be undone.</p>
        {staff ? <p>The questions they wrote and checked stay, shown as by a former staff member.</p> : <p>How often each question has been shown is still counted, without saying to whom.</p>}
        <p className="qb-muted">To stop them signing in and keep the account, block it instead.</p>
        <label htmlFor={field} className="qb-field">
          Type {person.email} to confirm
          <input id={field} type="email" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <div className="qb-inline">
          <button type="submit" className="qb-grave" disabled={!matches}>
            Delete the account
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
