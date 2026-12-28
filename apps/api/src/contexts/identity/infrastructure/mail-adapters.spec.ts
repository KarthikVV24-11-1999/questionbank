import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultMail } from '../public/composition.js';
import { SesMail } from './ses-mail.js';
import { DirectoryMail, MailProviderNotConfigured, MemoryMail, UnconfiguredMail } from './mail-adapters.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const message = { to: 'asha@example.com', purpose: 'password_recovery', subject: 'Reset your password', body: 'Your code is abc.' } as const;

describe('the development mail adapters', () => {
  it('writes a file a message, named by when and what it is for, holding who it is to and what it says', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qb-mail-'));
    roots.push(root);
    const mail = new DirectoryMail(join(root, 'outbox'), () => new Date('2026-11-02T09:00:00.000Z'));
    await mail.send(message);
    await mail.send({ ...message, purpose: 'email_verification' });
    const files = readdirSync(join(root, 'outbox')).sort();
    expect(files).toEqual(['2026-11-02T09-00-00-000Z-0001-password_recovery.txt', '2026-11-02T09-00-00-000Z-0002-email_verification.txt']);
    expect(readFileSync(join(root, 'outbox', files[0]!), 'utf8')).toBe('To: asha@example.com\nSubject: Reset your password\n\nYour code is abc.\n');
  });

  it('keeps messages in memory for a test', async () => {
    const mail = new MemoryMail();
    await mail.send(message);
    expect(mail.sent).toEqual([message]);
  });

  it('refuses to send where no provider is configured, rather than write a secret anywhere', async () => {
    await expect(new UnconfiguredMail().send()).rejects.toBeInstanceOf(MailProviderNotConfigured);
    await expect(new UnconfiguredMail().send()).rejects.toThrow('no mail provider is configured for this environment');
  });

  it('is chosen by environment: a directory in development, memory under test, a refusal in production', () => {
    const environment = { directory: '/nowhere', now: () => new Date() };
    expect(defaultMail({ ...environment, nodeEnv: 'development' })).toBeInstanceOf(DirectoryMail);
    expect(defaultMail({ ...environment, nodeEnv: 'test' })).toBeInstanceOf(MemoryMail);
    expect(defaultMail({ ...environment, nodeEnv: 'production' })).toBeInstanceOf(UnconfiguredMail);
  });

  it('sends through SES wherever it is configured but under test, and otherwise keeps to the environment: files in development, a refusal in production', () => {
    const environment = { directory: '/nowhere', now: () => new Date() };
    const ses = { region: 'eu-west-1', sender: 'a@b.example', accessKeyId: 'AKIDEXAMPLE0000000', secretAccessKey: 'x'.repeat(40) };
    expect(defaultMail({ ...environment, ses, nodeEnv: 'production' })).toBeInstanceOf(SesMail);
    expect(defaultMail({ ...environment, ses, nodeEnv: 'development' })).toBeInstanceOf(SesMail);
    expect(defaultMail({ ...environment, ses, nodeEnv: 'test' })).toBeInstanceOf(MemoryMail);
    expect(defaultMail({ ...environment, nodeEnv: 'development' })).toBeInstanceOf(DirectoryMail);
    expect(defaultMail({ ...environment, nodeEnv: 'production' })).toBeInstanceOf(UnconfiguredMail);
  });

  it('writes files in production only when asked in so many words, and SES still wins over it', () => {
    const environment = { directory: '/nowhere', now: () => new Date() };
    const ses = { region: 'eu-west-1', sender: 'a@b.example', accessKeyId: 'AKIDEXAMPLE0000000', secretAccessKey: 'x'.repeat(40) };
    expect(defaultMail({ ...environment, nodeEnv: 'production', toFiles: true })).toBeInstanceOf(DirectoryMail);
    expect(defaultMail({ ...environment, nodeEnv: 'production', toFiles: false })).toBeInstanceOf(UnconfiguredMail);
    expect(defaultMail({ ...environment, nodeEnv: 'production', toFiles: true, ses })).toBeInstanceOf(SesMail);
    expect(defaultMail({ ...environment, nodeEnv: 'test', toFiles: true })).toBeInstanceOf(MemoryMail);
  });
});
