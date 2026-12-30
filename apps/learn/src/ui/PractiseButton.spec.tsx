import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiProblemError } from '@questionbank/contracts/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyticsRig } from '../testing/analytics-rig.js';
import { aSigner, encode, aRunDocument } from '../testing/signed-package.js';
import { FakeApi } from '../testing/fakes.js';
import { concept, PROFILE, TAXONOMY } from '../testing/learning-fixtures.js';
import { PractiseButton } from './PractiseButton.js';

afterEach(cleanup);

const nothing = () => new ApiProblemError({ type: 'about:blank', title: 'Precondition failed', status: 412, detail: 'no published item matches', code: 'PreconditionFailed', retryable: false, correlationId: 'c', reason: 'NO_ITEMS_MATCH' } as never);

function button(stock: Record<string, { published: number; ready: number }>, over: { ready?: number | null } = {}) {
  const signer = aSigner();
  const bytes = encode(aRunDocument());
  const assessment = new FakeApi({ bytes, ...signer.sign(bytes), keyId: signer.keyId }, { keyId: signer.keyId, publicKey: signer.publicKey });
  for (const [topic, held] of Object.entries(stock)) assessment.stock.set(topic, held);
  const onOpen = vi.fn();
  const events = analyticsRig();
  render(
    <PractiseButton
      conceptIdentityId={concept(1)}
      topicName="Mole concept"
      others={[concept(2), concept(3)]}
      nameOf={async (topic) => (topic === concept(3) ? 'Angular momentum' : 'Another')}
      label="Practise this"
      source="recommendation"
      exam={{ examProfileVersionId: PROFILE, taxonomyVersionId: TAXONOMY }}
      assessment={assessment}
      context={{ lastAttemptId: null, pageKey: 'page', analytics: events.analytics }}
      onOpen={onOpen}
      {...over}
    />,
  );
  const practised = () => events.sent.filter((event) => event.event_name === 'practice.session_started').map((event) => (event.payload as { concept_ids: string[] }).concept_ids);
  const recordedOn = () => events.sent.filter((event) => event.event_name === 'practice.session_started').map((event) => (event as { context?: { concept_identity_id?: string } }).context?.concept_identity_id);
  return { assessment, onOpen, practised, recordedOn, flush: () => events.analytics.flush(), tap: () => userEvent.click(screen.getByRole('button', { name: 'Practise this' })) };
}

describe('a topic with nothing new left', () => {
  const used = { [concept(1)]: { published: 1, ready: 0 }, [concept(2)]: { published: 4, ready: 0 }, [concept(3)]: { published: 8, ready: 8 } };

  it('says so, offers the choice, and starts nothing by itself', async () => {
    const kit = button(used);
    await kit.tap();
    expect(await screen.findByRole('status')).toHaveTextContent('You’ve answered all 1 question we have on Mole concept so far.');
    expect(screen.getByRole('button', { name: 'Try them again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Practise Angular momentum instead' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(kit.assessment.practiceRequests).toEqual([]);
    expect(kit.onOpen).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Practise this' })).toBeEnabled();
  });

  it('gives the same questions again only when asked to', async () => {
    const kit = button(used);
    await kit.tap();
    await userEvent.click(await screen.findByRole('button', { name: 'Try them again' }));
    await vi.waitFor(() => expect(kit.onOpen).toHaveBeenCalledTimes(1));
    expect(kit.assessment.practiceRequests.map((sent) => [sent.request.conceptIdentityIds, sent.request.again])).toEqual([[[concept(1)], true]]);
  });

  it('starts the other topic the learner chooses, and records that topic as the one practised', async () => {
    const kit = button(used);
    await kit.tap();
    await userEvent.click(await screen.findByRole('button', { name: 'Practise Angular momentum instead' }));
    await vi.waitFor(() => expect(kit.onOpen).toHaveBeenCalledTimes(1));
    expect(kit.assessment.practiceRequests.map((sent) => sent.request.conceptIdentityIds)).toEqual([[concept(3)]]);
    kit.flush();
    await vi.waitFor(() => expect(kit.practised()).toEqual([[concept(3)]]));
    expect(kit.recordedOn()).toEqual([concept(3)]);
  });

  it('says there are none yet for a topic with no question at all, and offers no second go at them', async () => {
    const kit = button({ [concept(1)]: { published: 0, ready: 0 } });
    await kit.tap();
    expect(await screen.findByRole('status')).toHaveTextContent('We have no questions on Mole concept yet.');
    expect(screen.queryByRole('button', { name: 'Try them again' })).toBeNull();
  });

  it('says the same where the server finds nothing after it said there was something', async () => {
    const kit = button({ [concept(1)]: { published: 20, ready: 20 } });
    kit.assessment.createPracticeAttempt = async () => {
      throw nothing();
    };
    await kit.tap();
    expect(await screen.findByRole('status')).toHaveTextContent('all 20 questions we have on Mole concept');
    expect(kit.onOpen).not.toHaveBeenCalled();
  });
});

describe('a short run', () => {
  it('says how many there are before it starts, and starts on a yes', async () => {
    const kit = button({ [concept(1)]: { published: 2, ready: 2 } });
    await kit.tap();
    expect(await screen.findByRole('status')).toHaveTextContent('Only 2 questions are ready on Mole concept, so this will be a short run.');
    expect(kit.assessment.practiceRequests).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Start the short run' }));
    await vi.waitFor(() => expect(kit.onOpen).toHaveBeenCalledTimes(1));
  });

  it('does not ask again where the screen has already said so beside the button', async () => {
    const kit = button({ [concept(1)]: { published: 2, ready: 2 } }, { ready: 2 });
    await kit.tap();
    await vi.waitFor(() => expect(kit.onOpen).toHaveBeenCalledTimes(1));
  });
});
