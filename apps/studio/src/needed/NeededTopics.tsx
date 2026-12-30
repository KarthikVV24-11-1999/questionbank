import { useEffect, useState, type JSX } from 'react';
import type { ShortTopic } from '../publish/publish-api.js';

/**
 * Topics students are being told to practise that have too few published questions to practise them with: what to write next, for the teachers who write and the publishers who see to it
 * that it is written. No student is named.
 */
export interface NeededTopicsProps {
  readonly shortTopics: () => Promise<readonly ShortTopic[]>;
  /** Offered to a person who writes. */
  readonly onWrite?: () => void;
}

export function NeededTopics({ shortTopics, onWrite }: NeededTopicsProps): JSX.Element {
  const [topics, setTopics] = useState<readonly ShortTopic[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    shortTopics().then((found) => current && setTopics(found), () => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [shortTopics]);

  return (
    <section aria-label="Topics to write" className="qb-studio-stack">
      <p>Students are being told to practise these, and each has fewer than ten published questions.</p>
      {onWrite === undefined ? null : (
        <p>
          <button type="button" className="qb-button--main" onClick={onWrite}>
            Write a question
          </button>
        </p>
      )}
      {failed ? <p role="alert">The topics could not be loaded. Reload the page.</p> : null}
      {topics === null ? (
        failed ? null : <p role="status">Loading the topics…</p>
      ) : topics.length === 0 ? (
        <p>No topic students need is short of questions just now.</p>
      ) : (
        <table className="qb-table">
          <thead>
            <tr>
              <th scope="col">Topic</th>
              <th scope="col">Where it sits</th>
              <th scope="col">Published questions</th>
              <th scope="col">Students who need it</th>
            </tr>
          </thead>
          <tbody>
            {topics.map((topic) => (
              <tr key={topic.conceptIdentityId}>
                <th scope="row">{topic.name}</th>
                <td>{topic.path.join(' › ')}</td>
                <td>{topic.published}</td>
                <td>{topic.students}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
