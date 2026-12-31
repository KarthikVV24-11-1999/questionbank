import { createHmac } from 'node:crypto';
import type { AddressHash } from '../application/ports.js';

/** An address as the audit log keeps it: the same address always gives the same line, and the line cannot be turned back into the address. */
export const keyedAddressHash =
  (key: string): AddressHash =>
  (address) =>
    `address:${createHmac('sha256', key).update(address.trim().toLowerCase()).digest('hex')}`;
