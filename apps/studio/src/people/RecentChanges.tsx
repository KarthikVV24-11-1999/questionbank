import type { JSX } from 'react';
import type { AccountChange } from '@questionbank/contracts/staff-identity';
import { roleName, subjectName } from './names.js';

const GONE = 'someone since deleted';

function sentence(change: AccountChange): string {
  const by = change.bySystem ? 'The setup command' : (change.by ?? 'A former staff member');
  const person = change.person ?? GONE;
  const value = change.value ?? '';
  switch (change.action) {
    case 'PersonInvited':
      return `${by} invited ${person}`;
    case 'RoleAssigned':
      return `${by} gave ${person} the ${roleName(value)} role`;
    case 'RoleRemoved':
      return `${by} removed the ${roleName(value)} role from ${person}`;
    case 'SubjectAssigned':
      return `${by} gave ${person} the subject ${subjectName(value)}`;
    case 'SubjectRemoved':
      return `${by} removed the subject ${subjectName(value)} from ${person}`;
    case 'FirstAdminGranted':
      return `${by} made ${person} the first administrator`;
    case 'AccountBlocked':
      return `${by} blocked ${person}`;
    case 'AccountUnblocked':
      return `${by} unblocked ${person}`;
    case 'SignedOutByAdministrator':
      return `${by} signed ${person} out everywhere`;
    case 'PasswordResetSent':
      return `${by} sent ${person} a password reset`;
    case 'AccountDeleted':
      return `${by} deleted an account`;
    default:
      return `${by} changed ${person}`;
  }
}

export const day = (at: string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export const when = (at: string): string => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Who gave or removed what, and when, from the record that is kept of every change. */
export function RecentChanges({ changes }: { readonly changes: readonly AccountChange[] }): JSX.Element {
  return (
    <section aria-labelledby="recent-changes">
      <h2 id="recent-changes">Recent changes</h2>
      {changes.length === 0 ? (
        <p className="qb-muted">Nothing has been changed yet.</p>
      ) : (
        <ul className="qb-plain">
          {changes.map((change, index) => (
            <li key={index}>
              {sentence(change)} <time dateTime={change.at} className="qb-muted">{when(change.at)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
