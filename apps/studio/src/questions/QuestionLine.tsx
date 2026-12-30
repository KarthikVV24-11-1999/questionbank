import { ContentRenderer, MINIMUM_DEVICE_PROFILE, type ContentBody } from '@questionbank/content-renderer';
import type { JSX } from 'react';
import { wordsOf } from './words-of.js';

/** A question in a list, drawn as the question itself is, equations and all, and cut to a few lines by the style. */
export function QuestionLine({ stem }: { readonly stem: { readonly blocks?: readonly unknown[] } | undefined }): JSX.Element {
  if (wordsOf(stem) === '') return <p className="qb-line">A question with no words yet</p>;
  return (
    <div className="qb-line">
      <ContentRenderer body={stem as unknown as ContentBody} surface={MINIMUM_DEVICE_PROFILE} />
    </div>
  );
}
