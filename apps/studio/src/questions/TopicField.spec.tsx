import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { TOPICS } from '../testing/write-fakes.js';
import type { Topic } from '../write/write-api.js';
import { TopicField, narrowed } from './TopicField.js';

function Field({ topics = TOPICS, onChoose = () => undefined, first }: { readonly topics?: readonly Topic[]; readonly onChoose?: (topic: Topic | null) => void; readonly first?: readonly Topic[] }) {
  const [chosen, setChosen] = useState<Topic | undefined>(undefined);
  return <TopicField label="Topic" topics={topics} chosen={chosen} {...(first === undefined ? {} : { first })} onChoose={(topic) => (setChosen(topic ?? undefined), onChoose(topic))} />;
}
const field = () => screen.getByRole('combobox', { name: 'Topic' });
const listed = () => screen.queryAllByRole('option').map((one) => one.textContent);

describe('the topic field', () => {
  it('matches the name or any part of the path, in any order', () => {
    expect(narrowed(TOPICS, 'kinem').map((one) => one.path)).toEqual(['Physics › Mechanics › Kinematics']);
    expect(narrowed(TOPICS, 'kinem phys').map((one) => one.name)).toEqual(['Kinematics']);
    expect(narrowed(TOPICS, 'mechanics').map((one) => one.name)).toEqual(['Mechanics', 'Kinematics']);
    expect(narrowed(TOPICS, 'zebra')).toEqual([]);
  });

  it('is worked by the keyboard alone: type, move with the arrows, choose with Enter, and the whole path stays', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<Field onChoose={onChoose} />);
    await user.tab();
    expect(field()).toHaveFocus();
    await user.keyboard('mech');
    expect(listed()).toEqual(['Physics › Mechanics', 'Physics › Mechanics › Kinematics']);
    await user.keyboard('{ArrowDown}');
    expect(field()).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Physics › Mechanics › Kinematics' }).id);
    await user.keyboard('{Enter}');
    expect(onChoose).toHaveBeenLastCalledWith(TOPICS[1]);
    expect(field()).toHaveValue('Physics › Mechanics › Kinematics');
    expect(field()).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the choice when something is typed and left or escaped, and drops it when the field is emptied', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<Field onChoose={onChoose} />);
    await user.click(field());
    await user.click(screen.getByRole('option', { name: 'Chemistry › Organic chemistry' }));
    await user.type(field(), 'zz');
    expect(screen.getByRole('status')).toHaveTextContent('No topic matches.');
    await user.keyboard('{Escape}');
    expect(field()).toHaveValue('Chemistry › Organic chemistry');
    expect(onChoose).toHaveBeenCalledTimes(1);
    await user.clear(field());
    await user.tab();
    expect(onChoose).toHaveBeenLastCalledWith(null);
    expect(field()).toHaveValue('');
  });

  it('shows only so many, says how many more there are, lists the likely ones first, and passes an accessibility check', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 45 }, (_, at): Topic => ({ conceptIdentityId: `c${at}`, taxonomyVersionId: 'tv', name: `Topic ${at}`, path: `Physics › Topic ${at}`, subject: 'physics', exam: 'JEE' }));
    const { container } = render(<Field topics={many} first={[many[44] as Topic]} />);
    await user.click(field());
    expect(listed()).toHaveLength(30);
    expect(listed()[0]).toBe('Physics › Topic 44');
    expect(screen.getByRole('status')).toHaveTextContent('30 of 45 topics shown');
    expect(await accessibilityViolations(container)).toEqual([]);
  });
});
