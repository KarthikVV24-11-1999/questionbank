import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StudioShell } from './StudioShell.js';
import { visibleDestinations } from './navigation.js';
import { useWaitingCounts } from './use-waiting-counts.js';

describe('the counts beside Review and Publish', () => {
  it('reads only the ones the person is offered, and keeps what it had when a count cannot be read', async () => {
    const waiting = vi.fn(async () => ({ total: 6 }));
    const approved = vi.fn(async (): Promise<{ questions: readonly unknown[] }> => {
      throw new Error('down');
    });
    const offered = visibleDestinations(['reviewer']);
    const { result } = renderHook(() => useWaitingCounts('review-queue', offered, waiting, approved));
    await waitFor(() => expect(result.current[0]).toEqual({ 'review-queue': 6 }));
    expect(approved).not.toHaveBeenCalled();
    act(() => result.current[1]('publish', 2));
    expect(result.current[0]).toEqual({ 'review-queue': 6, publish: 2 });
  });

  it('are said beside the name, to the eye and to a screen reader, and not at all when nothing waits', () => {
    render(
      <StudioShell viewportWidth={1440} activeDestinationId="publish" onNavigate={() => undefined} destinations={visibleDestinations(['reviewer', 'content_ops'])} counts={{ 'review-queue': 6, publish: 0 }}>
        <p>page</p>
      </StudioShell>,
    );
    const sidebar = screen.getByRole('navigation', { name: 'Studio sections' });
    expect(within(sidebar).getByRole('button', { name: 'Review, 6 waiting' })).toHaveTextContent('Review6');
    expect(within(sidebar).getByRole('button', { name: 'Publish' })).toHaveTextContent(/^Publish$/u);
  });
});
