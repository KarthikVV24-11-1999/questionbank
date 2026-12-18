import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `main.tsx` runs its `createRoot(...).render(...)` call as a side effect of
 * being imported — the same thing `index.html`'s `<script type="module"
 * src="/src/main.tsx">` triggers. `vi.resetModules()` plus a dynamic
 * `import()` per test is what lets this spec import the real file twice
 * (missing-root, then present-root) rather than duplicating its JSX.
 */
describe('main.tsx — the mounted tree', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.resetModules();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('throws with a clear message when #root is missing from the document', async () => {
    await expect(import('./main.js')).rejects.toThrow(/#root element is missing/u);
  });

  /** What the server answers, by path: the Studio asks it who is signed in before it shows anything. */
  const serverSaying = (answers: Record<string, { status: number; body: unknown }>) => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      const path = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).pathname;
      seen.push(path);
      const answer = answers[path] ?? { status: 404, body: {} };
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': answer.status >= 400 ? 'application/problem+json' : 'application/json' } });
    });
    return seen;
  };
  const mount = async () => {
    // jsdom's default `innerWidth` (1024) is below the 1280px gate `ViewportGate` enforces (FRONTEND §2): widened so this exercises the mounted shell, not the gate's own alert.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    await expect(import('./main.js')).resolves.toBeDefined();
    return root;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });
  const unauthenticated = { status: 401, body: { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'x', code: 'Authentication', retryable: false, correlationId: 'c' } };

  it('asks the server who is signed in before it shows anything, and shows a sign-in form to nobody', async () => {
    const seen = serverSaying({ '/v1/identity/me': unauthenticated });
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Sign in to the Studio'));
    // (the development double-run of an effect asks twice)
    expect(new Set(seen)).toEqual(new Set(['/v1/identity/me']));
    expect(root.querySelector('.qb-studio-shell')).toBeNull();
  });

  it('mounts the shell for someone with a staff role, offering what their roles allow and a way to sign out', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'author'] } }, '/v1/authoring/drafts': { status: 200, body: { items: [], nextCursor: null } } });
    window.history.replaceState(null, '', '/authoring');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('.qb-studio-shell')).not.toBeNull());
    expect([...root.querySelectorAll('nav button')].map((button) => button.textContent)).toEqual(['Authoring']);
    expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Sign out')).toBe(true);
  });

  it('shows an administrator the People page, and nobody else', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'admin'] } }, '/v1/identity/people': { status: 200, body: { people: [] } } });
    window.history.replaceState(null, '', '/people');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('People'));
    expect([...root.querySelectorAll('nav button')].map((button) => button.textContent)).toEqual(['People']);
  });

  it('says a path the person is not offered is not there, without showing it', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'author'] } } });
    window.history.replaceState(null, '', '/people');
    const root = await mount();
    await vi.waitFor(() => expect(root.textContent).toContain('Page not found'));
    expect(root.textContent).not.toContain('Everyone with an account');
  });

  it('shows one sentence and no shell to someone with no role in the Studio', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner'] } } });
    const root = await mount();
    await vi.waitFor(() => expect(root.textContent).toContain('has no role in the Studio'));
    expect(root.querySelector('.qb-studio-shell')).toBeNull();
    expect(root.querySelector('nav')).toBeNull();
  });
});
