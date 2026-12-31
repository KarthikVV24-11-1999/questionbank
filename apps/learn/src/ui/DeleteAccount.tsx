import type { FormEvent, JSX } from 'react';
import type { IdentityApi } from '../api/identity-api.js';
import { authHref } from './auth-links.js';
import { useSubmit } from './use-remote.js';

/**
 * A student removing their own account, from the account menu. A disclosure holds it, as the menu itself is one, so that nothing here is state of ours: what goes is said first,
 * and the password is typed again because it cannot be undone.
 */
export function DeleteAccount({ identity, onOpen }: { readonly identity: IdentityApi; readonly onOpen: (href: string) => void }): JSX.Element {
  const removing = useSubmit((password: string) => identity.deleteAccount(password), () => onOpen(authHref('signin', { deleted: true })));
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    removing.go(String(new FormData(event.currentTarget).get('password') ?? ''));
  };

  return (
    <details className="qb-delete">
      <summary>Delete my account</summary>
      <section aria-label="Delete your account">
        <p>Your account and everything you have practised are removed. This cannot be undone.</p>
        <form onSubmit={submit}>
          <label className="qb-field">
            Your password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          {removing.failure === null ? null : <p role="alert">{removing.failure}</p>}
          <button type="submit" className="qb-grave" disabled={removing.busy}>
            Delete it for good
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.closest('form')!.reset();
              event.currentTarget.closest('details')!.open = false;
            }}
          >
            Keep it
          </button>
        </form>
      </section>
    </details>
  );
}
