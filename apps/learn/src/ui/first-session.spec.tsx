import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootPractice } from '../bootstrap.js';
import { analyticsRig } from '../testing/analytics-rig.js';
import { aRig, attemptWithLogDto, FakeApi, FakeLearningApi } from '../testing/fakes.js';
import { FakeIdentityApi } from '../testing/identity-fakes.js';
import { FakeProfileApi, MemoryDrafts } from '../testing/profile-fakes.js';
import { aRunDocument, aSigner, encode } from '../testing/signed-package.js';
import { createVerdictReporter } from '../practice/verdict-events.js';
import { RegisterScreen } from './AuthScreens.js';
import { OnboardingScreen } from './OnboardingScreen.js';
import { PracticeScreen } from './PracticeScreen.js';
import type { ScreenContext } from './screen-context.js';

afterEach(cleanup);

/**
 * The whole first session, walked the way a person walks it (Track P, P-4): create an account, choose an exam, a class and chapters, start the check, and be looking at the first question. The screens
 * are the real ones and the fakes are the servers; the only thing standing in for the browser is the address, which each screen hands on and this file follows. What it holds is the path's two promises:
 * nobody is sent to the home screen on the way, and nobody types an address.
 */
const RUN = 'att-1';

function Walk({ start, world }: { readonly start: string; readonly world: ReturnType<typeof makeWorld> }): JSX.Element {
  // the address is the one thing a browser holds, and standing in for the browser is this file's whole job
  const [page, setPage] = useState({ href: start, loads: 0 });
  // opening an address is loading the page again, even when it is the address already open
  const open = (next: string): void => {
    world.visited.push(next);
    setPage((was) => ({ href: next, loads: was.loads + 1 }));
  };
  const { href, loads } = page;
  const params = new URLSearchParams(href.replace(/^\?/u, ''));
  const context: ScreenContext = { lastAttemptId: null, pageKey: 'page', analytics: world.events.analytics };
  if (params.get('auth') === 'register') return <RegisterScreen identity={world.identity} waitFor={() => () => undefined} onOpen={open} />;
  if (params.get('onboarding') !== null) return <OnboardingScreen key={loads} profiles={world.profiles} drafts={world.drafts} assessment={world.api} mailSent={params.get('mail') === '1'} context={context} onOpen={open} />;
  const run = params.get('practice');
  if (run !== null) {
    return (
      <PracticeScreen
        boot={() => bootPractice({ api: world.api, ports: world.rig.ports, attemptId: run, deviceRef: 'phone' })}
        every={() => () => undefined}
        onOnline={() => () => undefined}
        assessment={world.api}
        learning={world.learning}
        attemptId={run}
        told={createVerdictReporter(world.events.analytics, run)}
        onOpen={open}
      />
    );
  }
  world.home.push(href);
  return <p>home</p>;
}

function makeWorld() {
  const signer = aSigner();
  const bytes = encode(aRunDocument(RUN));
  const api = new FakeApi({ bytes, ...signer.sign(bytes), keyId: signer.keyId }, { keyId: signer.keyId, publicKey: signer.publicKey });
  api.practicePackageResponse = { bytes, ...signer.sign(bytes), keyId: signer.keyId };
  api.stored = attemptWithLogDto({ attemptId: RUN, mode: 'practice', formId: null, sessionRef: null, shiftId: null, durationMs: null, windowClosesAt: null, deadline: null, state: 'in_progress', slotCount: 3, selectionStrategy: 'breadth' });
  return { api, rig: aRig(), identity: new FakeIdentityApi(), profiles: new FakeProfileApi(), drafts: new MemoryDrafts(), learning: new FakeLearningApi(), events: analyticsRig(), visited: [] as string[], home: [] as string[] };
}

describe('a first session, from nothing to the first question', () => {
  it('registers, chooses an exam, a class and chapters, starts the check and is looking at the first question: no visit to the home screen and no address typed', async () => {
    const world = makeWorld();
    render(<Walk start="?auth=register" world={world} />);

    await userEvent.type(screen.getByLabelText('Email address'), 'student@example.com');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'three ordinary words in a row');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));

    // signed in, so straight on to the exam, with the one quiet line and not the check-your-mail screen
    expect(await screen.findByRole('form', { name: 'Your exam' })).toBeInTheDocument();
    expect(screen.getByText(/We have sent a link to confirm your email address/u)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Check your mail' })).toBeNull();
    expect(world.identity.session).toBe(true);

    await userEvent.selectOptions(screen.getByRole('combobox'), 'JEE_MAIN|2027');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('radio', { name: 'Class 12' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Optics' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const check = await screen.findByRole('region', { name: 'Start with a check' });
    expect(check).toHaveTextContent('10 questions');
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(await screen.findByRole('region', { name: 'Question 1' })).toBeInTheDocument();
    await act(async () => undefined);
    // the way there: sign-up, the three questions, the check, the run — and the home screen is not on it
    expect(world.home).toEqual([]);
    expect(world.visited).toEqual(['?onboarding=1&mail=1', '?onboarding=1', '?onboarding=1', '?onboarding=1', `?practice=${RUN}`]);
    expect(world.profiles.updates.map((change) => Object.keys(change))).toEqual([['examCode', 'targetYear'], ['currentClass'], ['scopeNodeIds']]);
    expect(world.api.calls).toEqual(expect.arrayContaining(['createDiagnosticAttempt', 'startAttempt']));
  });

  it('keeps the check-your-mail screen for someone who could not be signed in: an address that already had an account is told what a new one is told', async () => {
    const world = makeWorld();
    world.identity.refuse.login = new Error('The email or password is not right.');
    const onOpen = vi.fn();
    render(<RegisterScreen identity={world.identity} waitFor={() => () => undefined} onOpen={onOpen} />);
    await userEvent.type(screen.getByLabelText('Email address'), 'known@example.com');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'three ordinary words in a row');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledWith('?auth=sent'));
  });
});
