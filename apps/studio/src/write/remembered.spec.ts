import { describe, expect, it } from 'vitest';
import { STORAGE_PREFIX, forgetWhatWasWritten } from './remembered.js';

describe('what was being written, when the person signs out', () => {
  it('is taken off the computer, and nothing else the browser holds is', () => {
    window.localStorage.clear();
    window.localStorage.setItem(`${STORAGE_PREFIX}u-1:new`, '{}');
    window.localStorage.setItem(`${STORAGE_PREFIX}u-1:item-1`, '{}');
    window.localStorage.setItem('something-else', 'kept');
    forgetWhatWasWritten();
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem('something-else')).toBe('kept');
  });
});
