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
    // a laptop's width, so that the screens are drawn as they are on one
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

  it('lands a person on the first screen they may use, in place of the address of the Studio, and offers what their roles allow with a way to sign out', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'author'], subjects: ['physics'] } }, '/v1/exams': { status: 200, body: { items: [] } } });
    window.history.replaceState(null, '', '/');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('.qb-studio-shell')).not.toBeNull());
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Write'));
    expect(window.location.pathname).toBe('/write');
    expect([...root.querySelectorAll('nav button')].map((button) => button.textContent)).toEqual(['Write', 'Upload', 'My questions', 'Topics to write']);
    expect([...root.querySelectorAll('button')].some((button) => button.textContent === 'Sign out')).toBe(true);
    // an author with one subject is not asked which
    await vi.waitFor(() => expect(root.querySelector('form[aria-label="Write a question"]')).not.toBeNull());
    expect(root.querySelector('#subject')).toBeNull();
  });

  it('lands an administrator on People', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'admin'] } }, '/v1/identity/people': { status: 200, body: { people: [] } }, '/v1/identity/people/changes': { status: 200, body: { changes: [] } } });
    window.history.replaceState(null, '', '/');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('People'));
    expect(window.location.pathname).toBe('/people');
  });

  it('tells a curator and an exam owner that their own screen is not built yet, in one sentence, with nothing to click but signing out', async () => {
    for (const [role, said] of [['curriculum_curator', 'the syllabus editor'], ['exam_owner', 'the exam owner']] as const) {
      vi.resetModules();
      document.body.innerHTML = '';
      serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', role] } } });
      window.history.replaceState(null, '', '/');
      const root = await mount();
      await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Nothing to open yet'));
      expect(root.querySelector('nav')).toBeNull();
      expect(root.querySelector('p')?.textContent).toContain(`The screen for ${said} is not built yet`);
      expect(root.textContent).not.toMatch(/review|publish/iu);
      expect([...root.querySelectorAll('button, a')].map((control) => control.textContent)).toEqual(['Sign out']);
    }
  });

  it('opens a reviewer on Review and Content operations on Publish, and a person with both roles sees both', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'reviewer', 'content_ops'], subjects: ['physics'] } }, '/v1/authoring/questions/approved': { status: 200, body: { questions: [] } } });
    window.history.replaceState(null, '', '/');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Review'));
    expect([...root.querySelectorAll('nav button')].map((button) => button.textContent)).toEqual(['Review', 'Publish', 'Generate', 'Topics to write']);
    expect(window.location.pathname).toBe('/review');
  });

  it('shows an administrator the People page, and nobody else', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'admin'] } }, '/v1/identity/people': { status: 200, body: { people: [] } }, '/v1/identity/people/changes': { status: 200, body: { changes: [] } } });
    window.history.replaceState(null, '', '/people');
    const root = await mount();
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('People'));
    // People is the one place an administrator alone has to be, so there is nothing to choose it from
    expect(root.querySelector('nav')).toBeNull();
  });

  it('says a path the person is not offered is not there, without showing it', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner', 'author'] } } });
    window.history.replaceState(null, '', '/people');
    const root = await mount();
    await vi.waitFor(() => expect(root.textContent).toContain('Page not found'));
    expect(root.textContent).not.toContain('Everyone with an account');
  });

  it('takes a person who signs in on a page they are not given to their first page, not to "Page not found"', async () => {
    let signedIn = false;
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      const path = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).pathname;
      if (path === '/v1/identity/login') signedIn = true;
      const answer =
        path === '/v1/identity/me' && !signedIn
          ? unauthenticated
          : path === '/v1/identity/me'
            ? { status: 200, body: { userId: 'u1', roles: ['learner', 'content_ops'] } }
            : path === '/v1/identity/login'
              ? { status: 200, body: {} }
              : { status: 200, body: { questions: [], items: [] } };
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': answer.status >= 400 ? 'application/problem+json' : 'application/json' } });
    });
    window.history.replaceState(null, '', '/people');
    const root = await mount();
    const { fireEvent } = await import('@testing-library/react');
    await vi.waitFor(() => expect(root.querySelector('h1')?.textContent).toBe('Sign in to the Studio'));
    const [email, password] = [...root.querySelectorAll('input')];
    fireEvent.change(email!, { target: { value: 'a@example.com' } });
    fireEvent.change(password!, { target: { value: 'a long and ordinary passphrase' } });
    fireEvent.submit(root.querySelector('form')!);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/publish'));
    expect(root.textContent).not.toContain('Page not found');
  });

  it('shows one sentence and no shell to someone with no role in the Studio', async () => {
    serverSaying({ '/v1/identity/me': { status: 200, body: { userId: 'u1', roles: ['learner'] } } });
    const root = await mount();
    await vi.waitFor(() => expect(root.textContent).toContain('has no role in the Studio'));
    expect(root.querySelector('.qb-studio-shell')).toBeNull();
    expect(root.querySelector('nav')).toBeNull();
  });
});
