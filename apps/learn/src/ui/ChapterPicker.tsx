import type { ChangeEvent, JSX } from 'react';
import type { ScopeOptionsDto } from '../api/learning-schemas.js';
import { inPaperOrder } from './subjects.js';

type Node = ScopeOptionsDto['nodes'][number];

interface Group {
  readonly subject: Node;
  readonly chapters: readonly Node[];
}

/**
 * The subjects of the syllabus, each with its own chapters, in the order the server handed them over. The server walks the tree (a subject, then its chapters), so this groups what it was given and sorts
 * nothing. Only a subject and the nodes directly under it are drawn: what is deeper is a topic, which a learner is not asked about (a chapter stands for everything under it when the scope is read).
 */
export function groupBySubject(nodes: ScopeOptionsDto['nodes']): readonly Group[] {
  const groups = new Map<string, { subject: Node; chapters: Node[] }>();
  for (const node of nodes) if (node.parentNodeId === null) groups.set(node.nodeId, { subject: node, chapters: [] });
  for (const node of nodes) if (node.parentNodeId !== null) groups.get(node.parentNodeId)?.chapters.push(node);
  return [...groups.values()];
}

const chaptersOf = (group: HTMLFieldSetElement): HTMLInputElement[] => [...group.querySelectorAll<HTMLInputElement>('input[name="chapter"]')];
const subjectBoxOf = (group: HTMLFieldSetElement): HTMLInputElement | null => group.querySelector<HTMLInputElement>('input[data-subject]');

/** Shows a subject's box as ticked when all its chapters are, partly ticked when some are. Read from the boxes themselves: the picker keeps no state of its own. */
function showSubject(group: HTMLFieldSetElement): void {
  const box = subjectBoxOf(group);
  if (box === null) return;
  const chapters = chaptersOf(group);
  const count = chapters.filter((chapter) => chapter.checked).length;
  const said = group.querySelector('[data-count]');
  if (said !== null) said.textContent = `${count} of ${chapters.length} chosen`;
  box.checked = chapters.length > 0 && count === chapters.length;
  box.indeterminate = count > 0 && count < chapters.length;
}

/**
 * What the learner has studied, chosen a chapter at a time under the subject it belongs to. Ticking a subject picks all of its chapters and unticking it clears them; a subject with some of its
 * chapters picked shows as partly ticked. The subject's own box is never sent: the form carries the chapters (`chapter`), which is what the scope is declared in. The boxes are the state (the form
 * is read when it is sent, as on every onboarding step), so a change is handled on the subject's group and nothing is held in the component.
 */
export function ChapterPicker({ options }: { readonly options: ScopeOptionsDto }): JSX.Element {
  const selected = new Set(options.selected);
  const change = (event: ChangeEvent<HTMLFieldSetElement>): void => {
    const group = event.currentTarget;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.dataset['subject'] !== undefined) for (const chapter of chaptersOf(group)) chapter.checked = target.checked;
    showSubject(group);
  };
  return (
    <div className="qb-subjects">
      {inPaperOrder(groupBySubject(options.nodes), (group) => group.subject.displayName).map(({ subject, chapters }) => (
        <fieldset key={subject.nodeId} onChange={change} ref={(group) => { if (group !== null) showSubject(group); }}>
          <legend>{subject.displayName}</legend>
          {chapters.length === 0 ? null : (
            <>
              <label className="qb-choice">
                <input type="checkbox" data-subject="" aria-label={`All of it: ${subject.displayName}`} /> All of it
              </label>
              <p className="qb-quiet" data-count="" />
            </>
          )}
          {chapters.map((chapter) => (
            <label key={chapter.nodeId} className="qb-choice qb-choice--nested">
              <input type="checkbox" name="chapter" value={chapter.nodeId} defaultChecked={selected.has(chapter.nodeId)} /> {chapter.displayName}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
