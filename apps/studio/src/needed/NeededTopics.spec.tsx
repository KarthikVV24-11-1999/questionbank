import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { NeededTopics } from './NeededTopics.js';

const TOPIC = { conceptIdentityId: 'c1', name: 'Mole concept', path: ['Chemistry', 'Basic concepts'], students: 3, published: 1 };

describe('the topics to write', () => {
  it('lists each with where it sits, what it has and who needs it, and offers to write one to a person who writes', async () => {
    const user = userEvent.setup();
    const onWrite = vi.fn();
    const { container } = render(<NeededTopics shortTopics={async () => [TOPIC]} onWrite={onWrite} />);
    const row = (await screen.findByRole('rowheader', { name: 'Mole concept' })).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Chemistry › Basic concepts', '1', '3']);
    await user.click(screen.getByRole('button', { name: 'Write a question' }));
    expect(onWrite).toHaveBeenCalledOnce();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('says so when none is short, or when they cannot be read, and offers no writing to a person who does not write', async () => {
    const view = render(<NeededTopics shortTopics={async () => []} />);
    expect(await screen.findByText('No topic students need is short of questions just now.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    render(<NeededTopics shortTopics={async () => Promise.reject(new Error('x'))} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
  });
});
