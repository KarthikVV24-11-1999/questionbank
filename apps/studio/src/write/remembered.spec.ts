import { describe, expect, it } from 'vitest';
import { STORAGE_PREFIX, forgetWhatWasWritten, somethingWouldBeLost } from './remembered.js';
import { blankDraft } from './write-model.js';

const keep = (key: string, stem: string): void => window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify({ draft: { ...blankDraft('physics'), stem }, base: null }));

describe('what was being written, when the person signs out', () => {
  it('is taken off the computer, and nothing else the browser holds is', () => {
    window.localStorage.clear();
    keep('u-1:new', 'words');
    keep('u-1:item-1', 'more');
    window.localStorage.setItem('something-else', 'kept');
    forgetWhatWasWritten();
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem('something-else')).toBe('kept');
  });

  it('is something to lose only when there are words in it', () => {
    window.localStorage.clear();
    expect(somethingWouldBeLost()).toBe(false);
    keep('u-1:new', '   ');
    expect(somethingWouldBeLost()).toBe(false);
    keep('u-1:new', 'A question');
    expect(somethingWouldBeLost()).toBe(true);
    window.localStorage.setItem(`${STORAGE_PREFIX}u-1:broken`, 'not json');
    forgetWhatWasWritten();
    expect(somethingWouldBeLost()).toBe(false);
  });
});
