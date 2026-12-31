import { useId, useState, type FormEvent, type JSX } from 'react';
import { PasswordCheck } from '../publish/PasswordCheck.js';
import { PasswordNeeded, type StaffApi } from '../session/staff-api.js';
import { NEEDS_SUBJECT, STAFF_CHOICES, SUBJECTS } from './names.js';

const toggled = (held: readonly string[], one: string): readonly string[] => (held.includes(one) ? held.filter((other) => other !== one) : [...held, one]);

/** Adding a member of staff: their address, what they will do, and in which subjects. They are sent one message with a link to choose a password. */
export function AddPerson({ api, onAdded }: { readonly api: StaffApi; readonly onAdded: () => void }): JSX.Element {
  const [email, setEmail] = useState('');
  const [roles, setRoles] = useState<readonly string[]>([]);
  const [subjects, setSubjects] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [needing, setNeeding] = useState(false);
  const emailId = useId();
  const needsSubject = roles.some((role) => NEEDS_SUBJECT.includes(role));

  const add = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const { sent } = await api.invite(email, roles, needsSubject ? subjects : []);
      setDone(sent ? `${email} is added and has been sent a link to choose a password.` : `${email} is added, but the message could not be sent. Send the invitation again from their row.`);
      setEmail('');
      setRoles([]);
      setSubjects([]);
      onAdded();
    } catch (error) {
      if (error instanceof PasswordNeeded) setNeeding(true);
      else setProblem(error instanceof Error ? error.message : 'That person could not be added.');
    }
    setBusy(false);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setDone(null);
    if (roles.length === 0) setProblem('Choose what they will do.');
    else if (needsSubject && subjects.length === 0) setProblem('Choose at least one subject they write or review in.');
    else void add();
  };

  return (
    <>
    <form aria-label="Add a person" className="qb-card" onSubmit={submit}>
      <h2>Add a person</h2>
      <label htmlFor={emailId} className="qb-field">
        Their email address
        <input id={emailId} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <fieldset>
        <legend>What they will do</legend>
        {STAFF_CHOICES.map(([id, label, line]) => (
          <label key={id} className="qb-choice">
            <input type="checkbox" checked={roles.includes(id)} aria-label={label} onChange={() => setRoles(toggled(roles, id))} />
            <span>
              <strong>{label}</strong>. {line}
            </span>
          </label>
        ))}
      </fieldset>
      {needsSubject ? (
        <fieldset>
          <legend>Subjects they write or review in</legend>
          {SUBJECTS.map(([id, label]) => (
            <label key={id} className="qb-choice">
              <input type="checkbox" checked={subjects.includes(id)} onChange={() => setSubjects(toggled(subjects, id))} />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}
      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}
      <button type="submit" className="qb-button--main" disabled={busy}>
        Send the invitation
      </button>
    </form>
      {needing ? (
        <PasswordCheck
          saying={`To add ${email}, type your password again.`}
          stepUp={api.stepUp}
          onDone={() => {
            setNeeding(false);
            void add();
          }}
          onCancel={() => setNeeding(false)}
        />
      ) : null}
    </>
  );
}
