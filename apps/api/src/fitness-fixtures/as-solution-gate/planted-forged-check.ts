import { makeCheckedSlot } from '../../contexts/assessment/domain/checked-slot.js';

/** A handler that decides for itself that a slot is checked: the right answer reached without the check. */
export const forged = makeCheckedSlot('attempt', 'slot', 'version');
