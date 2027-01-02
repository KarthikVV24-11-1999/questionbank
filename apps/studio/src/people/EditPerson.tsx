import { useState, type FormEvent, type JSX } from 'react';
import type { Person } from '@questionbank/contracts/staff-identity';
import { PasswordCheck } from '../publish/PasswordCheck.js';
import type { StaffApi } from '../session/staff-api.js';
import { Dialog } from '../shell/Dialog.js';
import { NEEDS_SUBJECT, STAFF_CHOICES, SUBJECTS, roleName, subjectName } from './names.js';

/** Roles with no screen of their own: shown to a person who holds one, so that it can be removed, and offered to nobody else. */
const REMOVABLE_ONLY = ['exam_owner', 'ops'];

interface Difference {
  readonly said: string;
  readonly make: (api: StaffApi) => Promise<void>;
}

/** What Save would do, in the order it is done: everything given before anything removed, so that a person is never left with no role on the way. */
function differences(person: Person, roles: readonly string[], subjects: readonly string[]): readonly Difference[] {
  const held = person.subjects ?? [];
  const email = person.email;
  return [
    ...roles.filter((role) => !person.roles.includes(role)).map((role): Difference => ({ said: `+ ${roleName(role)}`, make: (api) => api.assign(email, role) })),
    ...subjects.filter((subject) => !held.includes(subject)).map((subject): Difference => ({ said: `+ ${subjectName(subject)}`, make: (api) => api.assignSubject(email, subject) })),
    ...held.filter((subject) => !subjects.includes(subject)).map((subject): Difference => ({ said: `− ${subjectName(subject)}`, make: (api) => api.removeSubject(email, subject) })),
    ...person.roles.filter((role) => !roles.includes(role)).map((role): Difference => ({ said: `− ${roleName(role)}`, make: (api) => api.remove(email, role) })),
  ];
}

const toggled = (held: readonly string[], one: string): readonly string[] => (held.includes(one) ? held.filter((other) => other !== one) : [...held, one]);

/** One person's roles and subjects, changed together and saved once, with the password typed once for all of it. On one's own account, what is held stays ticked: it can only be added to. */
export function EditPerson({ api, person, mine = false, onClose, onSaved }: { readonly api: StaffApi; readonly person: Person; readonly mine?: boolean; readonly onClose: () => void; readonly onSaved: (said: string, problem: string | null) => void }): JSX.Element {
  const [roles, setRoles] = useState<readonly string[]>(person.roles);
  const [subjects, setSubjects] = useState<readonly string[]>(person.subjects ?? []);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const changes = differences(person, roles, subjects);
  const summary = `${person.email}: ${changes.map((change) => change.said).join(', ')}`;
  const needsSubject = roles.some((role) => NEEDS_SUBJECT.includes(role) && !person.roles.includes(role)) && subjects.length === 0;
  const unfit = roles.length === 0 ? 'A person must keep at least one role.' : needsSubject ? 'Choose at least one subject they write or review in.' : null;
  const offered = [...STAFF_CHOICES.map(([id]) => id), ...REMOVABLE_ONLY.filter((role) => person.roles.includes(role))];

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (changes.length > 0 && unfit === null) setConfirming(true);
  };

  const save = async (): Promise<void> => {
    setConfirming(false);
    setSaving(true);
    try {
      for (const change of changes) await change.make(api);
      onSaved(`Saved. ${summary}`, null);
    } catch (error) {
      onSaved('', `Not everything was saved. ${error instanceof Error ? error.message : 'That could not be done.'}`);
    }
  };

  if (confirming) return <PasswordCheck saying={`Save these changes? ${summary}`} stepUp={api.stepUp} onDone={() => void save()} onCancel={() => setConfirming(false)} />;
  return (
    <Dialog label={`Edit ${person.email}`} onClose={onClose}>
      <form onSubmit={submit}>
        <h2>Edit {person.email}</h2>
        <fieldset>
          <legend>Roles</legend>
          {offered.map((role) => (
            <label key={role} className="qb-choice">
              <input type="checkbox" checked={roles.includes(role)} disabled={mine && person.roles.includes(role)} onChange={() => setRoles(toggled(roles, role))} />
              {roleName(role)}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Subjects they write or review in</legend>
          {SUBJECTS.map(([id, label]) => (
            <label key={id} className="qb-choice">
              <input type="checkbox" checked={subjects.includes(id)} disabled={mine && (person.subjects ?? []).includes(id)} onChange={() => setSubjects(toggled(subjects, id))} />
              {label}
            </label>
          ))}
        </fieldset>
        {mine ? <p>This is your own account. You can add to it; another administrator takes things away.</p> : null}
        <p role="status">{unfit ?? (changes.length === 0 ? 'No changes yet.' : summary)}</p>
        <div className="qb-inline">
          <button type="submit" className="qb-button--main" disabled={saving || changes.length === 0 || unfit !== null}>
            Save
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
