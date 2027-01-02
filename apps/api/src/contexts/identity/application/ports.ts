import type { PrincipalRef } from '@questionbank/domain-types';
import type { PasswordParameters, StoredCredential } from '../domain/password-hash.js';
import type { OneTimeTokenPurpose } from '../domain/session-policy.js';
import type { User } from '../domain/user.js';
import type { AuthorizationContext } from './authorization.js';

export interface ApplicationContext extends AuthorizationContext {
  readonly correlationId: string;
}

/** One row per consequential command (DATA-ARCHITECTURE P3), and one per sign-in: a session row goes with the account it belongs to, and the log is what can still say that an address signed in. */
export interface AuditRecord {
  readonly principal: PrincipalRef;
  readonly action: string;
  readonly targetContext: 'identity';
  readonly targetType: string;
  readonly targetId: string;
  readonly correlationId: string;
  readonly occurredAt: Date;
  /** Where a row is about an address, the keyed hash of it. No row holds an address. */
  readonly justification?: string;
}

export type AddressHash = (address: string) => string;

/**
 * How an audit row is written (M8-14): with the change it records, in the same transaction, by the store that makes the change. A store method that audits takes the record (or, where
 * the person is only known inside the transaction, a function from their id to it), so a handler cannot make the change and forget the row, and a failure of either takes both back.
 * The recorder is handed the transaction's connection, never a pool. `platform/persistence/audit-recorder.ts` implements this; a spec assigns it to this shape.
 */
export interface TransactionalAudit {
  recordWithin(db: { query(text: string, values?: unknown[]): Promise<unknown> }, entry: AuditRecord): Promise<void>;
}

export type AuditFor = (userId: string) => AuditRecord;

export interface Clock {
  now(): Date;
}

export interface IdentifierFactory {
  next(): string;
}

/** The password hash. Randomness and the memory-hard work are its; what the parameters mean is the domain's. */
export interface PasswordHasher {
  /** The parameters a new credential is made under: today's. */
  readonly parameters: PasswordParameters;
  hash(password: string): Promise<StoredCredential>;
  /** In constant time, under the parameters the credential carries. */
  verify(password: string, stored: StoredCredential): Promise<boolean>;
}

/**
 * Where a password is looked up to see whether it is known to be bad (M8-11). The answer is one of three, and the third is a value and not an exception so that a source that
 * can fail (a network service) and one that cannot (a list in memory) have the same shape: `PasswordScreen` decides what an `unavailable` means, not the source.
 *
 * `normalised` is the password in the one form the hasher derives from (`normalisePassword`). A source that calls out must bound its own time and answer `unavailable` when it is
 * out of it; it is never handed anything but the password, and a source that sends it anywhere sends no more than a prefix of its hash.
 */
export type BreachVerdict = 'breached' | 'not_found' | 'unavailable';

export interface BreachedPasswords {
  lookup(normalised: string): Promise<BreachVerdict>;
}

/** The record a lapse of the check leaves: the check could not be made, and the password was accepted without it. */
export interface BreachCheckLog {
  unavailable(entry: { readonly action: string; readonly correlationId: string; readonly reason: 'source_unavailable' | 'source_error' }): void;
}

/** Opaque random tokens, and the one-way function they are stored under. */
export interface TokenFactory {
  /** 32 random bytes, base64url: shown once, to the person it was issued to. */
  newToken(): string;
  /** SHA-256 of the token. */
  hashToken(token: string): Uint8Array;
}

export interface UserWithCredential {
  readonly user: User;
  readonly credential: StoredCredential | null;
}

export interface UserStore {
  findByEmail(emailNormalized: string): Promise<UserWithCredential | null>;
  findById(userId: string): Promise<UserWithCredential | null>;
  /** `false` where the address is already taken, however the race went. The audit row is written with the user, and only if there is one. */
  create(user: User, credential: StoredCredential, audit: AuditRecord): Promise<boolean>;
  /** Rewrites a credential under newer parameters, after a successful login. The password has not changed. */
  rehash(userId: string, credential: StoredCredential, at: Date): Promise<void>;
}

export type SessionRevocation = 'logout' | 'logout_all' | 'rotated' | 'device_limit' | 'password_changed' | 'password_reset' | 'disabled';

export interface SessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly tokenHash: Uint8Array;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  /** Why it was ended (`logout`, `device_limit`, ...), where it was. */
  readonly revokedReason: string | null;
  readonly rotatedFrom: string | null;
  /** When the person last typed their password again on this session, or `null` if they have not (ADR-0067). */
  readonly steppedUpAt: Date | null;
}

export interface NewSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly tokenHash: Uint8Array;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly rotatedFrom: string | null;
}

export interface SessionStore {
  /** Stores the session, and revokes the user's oldest live ones until no more than `maxLive` are left (the new one counts), in one transaction. */
  insertWithinLimit(session: NewSession, maxLive: number, audit?: AuditRecord): Promise<{ readonly revokedForLimit: number }>;
  findByTokenHash(tokenHash: Uint8Array): Promise<SessionRecord | null>;
  touch(sessionId: string, at: Date): Promise<void>;
  /** Records that the person typed their password again on this session, at `at`. `false` if the session is not live. */
  recordStepUp(sessionId: string, at: Date): Promise<boolean>;
  /** `true` if this call revoked it; a session already revoked is not revoked again. */
  revoke(sessionId: string, reason: SessionRevocation, at: Date): Promise<boolean>;
  /** Replaces a session with a new one, atomically: the old is revoked as `rotated` only if it was live. `false` if it was not. */
  rotate(oldSessionId: string, replacement: NewSession, at: Date): Promise<boolean>;
}

export interface OneTimeTokenStore {
  /** Stores a token for the user and purpose and supersedes every earlier one still open, in one transaction. */
  issue(token: { readonly tokenId: string; readonly userId: string; readonly purpose: OneTimeTokenPurpose; readonly tokenHash: Uint8Array; readonly createdAt: Date; readonly expiresAt: Date }): Promise<void>;
  /**
   * Spends an open, unexpired verification code, once, marks its owner's address verified and writes the audit row, in one transaction; says whose it was. `null` for a code that is unknown,
   * used, superseded or expired — all alike.
   */
  verifyEmail(tokenHash: Uint8Array, at: Date, audit: AuditFor): Promise<{ readonly userId: string } | null>;
}

/** The accounts an administrator makes for staff, which have no password until the person chooses one. */
export interface InvitationStore {
  /** Makes the account and writes its audit rows together. `false` where the address already has an account, however the race went. */
  invite(user: User, audits: readonly AuditRecord[]): Promise<boolean>;
  /** The address an open, unexpired invitation is for, spending nothing. `null` for a code that does not hold. */
  addressFor(tokenHash: Uint8Array, at: Date): Promise<string | null>;
  /** Spends an open invitation, once: gives the account its first password, marks its address confirmed and writes the audit row. `null` for a code that does not hold. */
  accept(change: { readonly tokenHash: Uint8Array; readonly credential: StoredCredential; readonly at: Date; readonly audit: AuditFor }): Promise<{ readonly userId: string; readonly email: string } | null>;
}

/** Writes that change a credential and must take the user's sessions with them, atomically. */
export interface CredentialStore {
  /** Replaces the credential and revokes every session of the user but `exceptSessionId`, in one transaction. */
  replaceAndRevoke(change: { readonly userId: string; readonly credential: StoredCredential; readonly at: Date; readonly exceptSessionId: string | null; readonly reason: SessionRevocation; readonly audit: AuditRecord }): Promise<{ readonly revoked: number }>;
  /** Consumes a recovery token, replaces the credential, and revokes every session of the user, in one transaction. `null` where the token does not hold. */
  resetWithToken(change: { readonly tokenHash: Uint8Array; readonly credential: StoredCredential; readonly at: Date; readonly audit: AuditFor }): Promise<{ readonly userId: string; readonly revoked: number } | null>;
  /** Every session of the user, revoked. */
  revokeAll(userId: string, at: Date, reason: SessionRevocation, audit: AuditRecord): Promise<number>;
}

/**
 * Roles, changed under the rules that keep somebody able to administer (M8-12). The store makes each change atomically and decides the two it must decide inside the transaction:
 * that nobody is left with no role, and that the last enabled `admin` is not removed, which two concurrent removals would otherwise both pass. Nobody changes their own roles.
 */
export type RoleOperation = 'assign' | 'remove';

export type RoleChangeOutcome =
  | { readonly status: 'changed' | 'unchanged'; readonly userId: string; readonly roles: readonly string[] }
  | { readonly status: 'not_found' | 'last_role' | 'last_admin' | 'self' };

export type SubjectChangeOutcome =
  | { readonly status: 'changed' | 'unchanged'; readonly userId: string; readonly subjects: readonly string[] }
  | { readonly status: 'not_found' | 'self' };

export type FirstAdminOutcome = { readonly status: 'granted'; readonly userId: string } | { readonly status: 'not_found' | 'not_verified' | 'admin_exists' };

export interface PersonRow {
  readonly userId: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly subjects: readonly string[];
  readonly disabled: boolean;
  /** Added by an administrator and no password chosen yet. */
  readonly invited: boolean;
  /** Whether the address has been shown to be theirs. */
  readonly confirmed: boolean;
  /** When the open invitation's link stops working, where there is one. */
  readonly invitationExpiresAt: string | null;
  /** The last time they signed in; a session carried on from an earlier one does not count. */
  readonly lastSignedInAt: string | null;
}

/** One line of what has been done to people's accounts, read from the audit log. An address is `null` where the account is gone. */
export interface AccountChange {
  readonly at: string;
  readonly action: string;
  /** The role or subject, where the change is of one. */
  readonly value: string | null;
  readonly by: string | null;
  /** Done by the command an operator runs, and by no person. */
  readonly bySystem: boolean;
  readonly person: string | null;
}

export interface RoleStore {
  /** `actorId` is who is asking: a person's own roles are not theirs to change, so a change aimed at the asker is `self`. A change that changes something writes its audit row in the same transaction; one that changes nothing writes none. */
  change(change: { readonly actorId: string; readonly email: string; readonly role: string; readonly operation: RoleOperation; readonly audit: AuditFor }): Promise<RoleChangeOutcome>;
  /** Gives a person a subject, or takes it away. Like a role: nobody changes their own, a change that changes something is audited in the same transaction, and one that changes nothing is not. */
  changeSubject(change: { readonly actorId: string; readonly email: string; readonly subject: string; readonly operation: RoleOperation; readonly audit: AuditFor }): Promise<SubjectChangeOutcome>;
  /** Makes the user with this verified address an `admin` if, and only if, no enabled admin exists; the check and the grant are one transaction, serialised against a second caller. */
  grantFirstAdmin(email: string, audit: AuditFor): Promise<FirstAdminOutcome>;
  /** Everyone who has an account, with the roles they hold, by address. For the administrator's page of people. */
  list(): Promise<readonly PersonRow[]>;
  /** The latest changes made to accounts, newest first. */
  recentChanges(limit: number): Promise<readonly AccountChange[]>;
}

export type AccountOutcome = 'done' | 'unchanged' | 'not_found' | 'self' | 'last_admin';

/** What is done to a whole account. Each change and its audit row are one transaction. */
export interface AccountStore {
  /** Blocks the account, ends its sessions and makes its codes worthless. */
  block(change: { readonly actorId: string; readonly userId: string; readonly at: Date; readonly audit: AuditRecord }): Promise<AccountOutcome>;
  unblock(change: { readonly userId: string; readonly audit: AuditRecord }): Promise<AccountOutcome>;
  /** Removes the account and what the person practised. `actorId` is `null` where a person removes their own, or the system does. */
  erase(change: { readonly actorId: string | null; readonly userId: string; readonly audit: AuditRecord }): Promise<AccountOutcome>;
  /** Marks as reminded, once each, the students created before then whose address is still unconfirmed, and says who they are. */
  claimReminders(createdBefore: Date, at: Date): Promise<ReadonlyArray<{ readonly userId: string; readonly email: string }>>;
  /** The students to remove: created before the first time, address never confirmed, and reminded before the second (a blocked account needs no reminder). */
  unconfirmed(createdBefore: Date, remindedBefore: Date): Promise<ReadonlyArray<{ readonly userId: string; readonly email: string }>>;
}

export type MailPurpose = 'email_verification' | 'password_recovery' | 'already_registered' | 'invitation';

export interface MailMessage {
  readonly to: string;
  readonly purpose: MailPurpose;
  readonly subject: string;
  /** For the first two it carries a secret token; an adapter delivers it and never logs it. */
  readonly body: string;
}

/** The seam to whatever sends mail. The provider is a later decision; see the context README for what an adapter has to satisfy. */
export interface MailPort {
  send(message: MailMessage): Promise<void>;
}

export interface IdentitySettings {
  readonly maxSessionsPerUser: number;
}

/**
 * The rate limiter and the bound on hashing, as identity asks for them (M8-06 to M8-08). A context reaches `platform/` for the role vocabulary and nothing else (ADR-0026), so the shapes
 * are declared here and the composition root hands in the platform's implementations, which satisfy them structurally. `platform/rate-limit/identity-ports.spec.ts` assigns each of the
 * platform's to each of these, so a change on either side that breaks the fit fails a build.
 */
export interface RateTier {
  readonly max: number;
  readonly windowMs: number;
}

export interface RatePolicy {
  readonly tiers: readonly RateTier[];
}

export type RateTierName = 'burst' | 'sustained';

export type RateDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number; readonly tier: RateTierName };

export interface RateLimiter {
  hit(key: string, policy: RatePolicy): Promise<RateDecision>;
}

/** What a route class is limited by: where the request came from, and whom it is about. */
export interface RouteLimits {
  readonly source: RatePolicy;
  readonly subject: RatePolicy | null;
}

/** Runs expensive work so that only so much of it is in flight, and refuses with a saturation when there is no room. */
export interface BoundedRunner {
  run<T>(work: () => Promise<T>): Promise<T>;
}
