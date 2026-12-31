import type { JSX } from 'react';
import type { IdentityApi } from '../api/identity-api.js';
import { authHref } from './auth-links.js';
import { DeleteAccount } from './DeleteAccount.js';
import { PRODUCT_NAME } from './product.js';
import { screenHref } from './screen-context.js';
import { useAction } from './use-remote.js';

const PLACES = [
  { name: 'Home', href: screenHref({}), at: (query: URLSearchParams) => !query.has('map') && !query.has('topic') && !query.has('onboarding') && !query.has('report') },
  { name: 'Practice', href: screenHref({ map: 'chapters' }), at: (query: URLSearchParams) => query.get('map') === 'chapters' },
  { name: 'Where you stand', href: screenHref({ map: true }), at: (query: URLSearchParams) => query.has('topic') || (query.has('map') && query.get('map') !== 'chapters') },
] as const;

/**
 * The top of every page outside a run or a paper: the product's name, the three places, and what a person can do about their account. The account menu is a disclosure, so it holds nothing
 * and needs no script of ours.
 */
export function AppHeader({ identity, address, onOpen }: { readonly identity: IdentityApi; readonly address: string; readonly onOpen: (href: string) => void }): JSX.Element {
  const out = useAction(() => identity.logout(), () => onOpen(authHref('signin')));
  const query = new URLSearchParams(address);
  return (
    <header className="qb-header">
      <a className="qb-brand" href={screenHref({})}>
        {PRODUCT_NAME}
      </a>
      <nav aria-label="Main">
        {PLACES.map((place) => (
          <a key={place.name} href={place.href} {...(place.at(query) ? { 'aria-current': 'page' as const } : {})}>
            {place.name}
          </a>
        ))}
      </nav>
      <nav aria-label="Your account" className="qb-account">
        <details>
          <summary>Account</summary>
          <div>
            <a href={screenHref({ onboarding: 'exam' })}>Change exam and chapters</a>
            <button type="button" onClick={out.go} disabled={out.busy}>
              Sign out
            </button>
            <DeleteAccount identity={identity} onOpen={onOpen} />
          </div>
        </details>
      </nav>
      {out.failure === null ? null : <p role="alert">{out.failure}</p>}
    </header>
  );
}
