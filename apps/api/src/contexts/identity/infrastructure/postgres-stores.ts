import type { Pool, PoolClient } from 'pg';
import type { StoredCredential } from '../domain/password-hash.js';
import type { OneTimeTokenPurpose } from '../domain/session-policy.js';
import type { User } from '../domain/user.js';
import { ROLES } from '../../../platform/auth/roles.js';
import type { AccountOutcome, AccountStore, AccountChange, InvitationStore, AuditFor, AuditRecord, CredentialStore, FirstAdminOutcome, TransactionalAudit, RoleChangeOutcome, RoleOperation, RoleStore, SubjectChangeOutcome, NewSession, OneTimeTokenStore, PersonRow, SessionRecord, SessionRevocation, SessionStore, UserStore, UserWithCredential } from '../application/ports.js';

/**
 * Identity's tables (M8-01). Every write that has to move together does so in one transaction: a credential that changes takes the user's sessions with it, a rotated
 * session is replaced and ended at once, a token is spent and the password changed together. A failure between the halves would leave a login standing that should not be.
 */
/**
 * (M8-14, closes D106 in docs/DEBT.md.) Each store method that audits takes the record and writes it on the connection of its own transaction, after the change it records, so the
 * two commit together or roll back together. The recorder is handed the client and never the pool (DEC-M8-7 in docs/IMPLEMENTATION-DECISIONS.md).
 */
async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface UserRow {
  user_id: string;
  email: string;
  email_normalized: string;
  email_verified_at: Date | null;
  roles: string[];
  subjects: string[];
  disabled_at: Date | null;
  created_at: Date;
  algorithm: 'scrypt' | null;
  n: number | null;
  r: number | null;
  p: number | null;
  key_length: number | null;
  salt: Buffer | null;
  hash: Buffer | null;
}

const USER_SELECT = `SELECT u.user_id, u.email, u.email_normalized, u.email_verified_at, u.roles, u.subjects, u.disabled_at, u.created_at,
                            c.algorithm, c.n, c.r, c.p, c.key_length, c.salt, c.hash
                       FROM identity.app_user u LEFT JOIN identity.credential c USING (user_id)`;

function toUser(row: UserRow): UserWithCredential {
  const user: User = Object.freeze({ userId: row.user_id, email: row.email, emailNormalized: row.email_normalized, emailVerifiedAt: row.email_verified_at, roles: Object.freeze([...row.roles]), subjects: Object.freeze([...row.subjects]), disabledAt: row.disabled_at, createdAt: row.created_at });
  const credential: StoredCredential | null =
    row.algorithm === null || row.n === null || row.r === null || row.p === null || row.key_length === null || row.salt === null || row.hash === null
      ? null
      : { parameters: { algorithm: row.algorithm, n: row.n, r: row.r, p: row.p, keyLength: row.key_length }, salt: row.salt, hash: row.hash };
  return { user, credential };
}

const credentialColumns = (credential: StoredCredential) => [credential.parameters.algorithm, credential.parameters.n, credential.parameters.r, credential.parameters.p, credential.parameters.keyLength, Buffer.from(credential.salt), Buffer.from(credential.hash)];

export class PostgresUserStore implements UserStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  async findByEmail(emailNormalized: string): Promise<UserWithCredential | null> {
    const { rows } = await this.pool.query<UserRow>(`${USER_SELECT} WHERE u.email_normalized = $1`, [emailNormalized]);
    return rows[0] === undefined ? null : toUser(rows[0]);
  }

  async findById(userId: string): Promise<UserWithCredential | null> {
    const { rows } = await this.pool.query<UserRow>(`${USER_SELECT} WHERE u.user_id = $1`, [userId]);
    return rows[0] === undefined ? null : toUser(rows[0]);
  }

  async create(user: User, credential: StoredCredential, audit: AuditRecord): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const inserted = await client.query(
        `INSERT INTO identity.app_user (user_id, email, email_normalized, roles, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email_normalized) DO NOTHING`,
        [user.userId, user.email, user.emailNormalized, [...user.roles], user.createdAt],
      );
      if (inserted.rowCount === 0) return false;
      await client.query(`INSERT INTO identity.credential (user_id, algorithm, n, r, p, key_length, salt, hash, changed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [user.userId, ...credentialColumns(credential), user.createdAt]);
      await this.audit.recordWithin(client, audit);
      return true;
    });
  }

  async rehash(userId: string, credential: StoredCredential, at: Date): Promise<void> {
    await this.pool.query('UPDATE identity.credential SET algorithm = $2, n = $3, r = $4, p = $5, key_length = $6, salt = $7, hash = $8, changed_at = $9 WHERE user_id = $1', [userId, ...credentialColumns(credential), at]);
  }
}

export class PostgresInvitationStore implements InvitationStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  async invite(user: User, audits: readonly AuditRecord[]): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const inserted = await client.query(
        `INSERT INTO identity.app_user (user_id, email, email_normalized, roles, subjects, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (email_normalized) DO NOTHING`,
        [user.userId, user.email, user.emailNormalized, [...user.roles], [...(user.subjects ?? [])], user.createdAt],
      );
      if (inserted.rowCount === 0) return false;
      for (const audit of audits) await this.audit.recordWithin(client, audit);
      return true;
    });
  }

  async addressFor(tokenHash: Uint8Array, at: Date): Promise<string | null> {
    const { rows } = await this.pool.query<{ email: string }>(
      `SELECT u.email FROM identity.one_time_token t JOIN identity.app_user u ON u.user_id = t.user_id
        WHERE t.token_hash = $1 AND t.purpose = 'invitation' AND t.used_at IS NULL AND t.superseded_at IS NULL AND t.expires_at > $2 AND u.disabled_at IS NULL`,
      [Buffer.from(tokenHash), at],
    );
    return rows[0]?.email ?? null;
  }

  async accept(change: { readonly tokenHash: Uint8Array; readonly credential: StoredCredential; readonly at: Date; readonly audit: AuditFor }): Promise<{ readonly userId: string; readonly email: string } | null> {
    return inTransaction(this.pool, async (client) => {
      const spent = await consumeOn(client, change.tokenHash, 'invitation', change.at);
      if (spent === null) return null;
      const { rows } = await client.query<{ email: string }>('UPDATE identity.app_user SET email_verified_at = COALESCE(email_verified_at, $2) WHERE user_id = $1 AND disabled_at IS NULL RETURNING email', [spent.userId, change.at]);
      if (rows[0] === undefined) return null;
      const made = await client.query(
        `INSERT INTO identity.credential (user_id, algorithm, n, r, p, key_length, salt, hash, changed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (user_id) DO NOTHING`,
        [spent.userId, ...credentialColumns(change.credential), change.at],
      );
      if (made.rowCount === 0) return null;
      await this.audit.recordWithin(client, change.audit(spent.userId));
      return { userId: spent.userId, email: rows[0].email };
    });
  }
}

interface SessionRow {
  session_id: string;
  user_id: string;
  token_hash: Buffer;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: string | null;
  rotated_from: string | null;
  stepped_up_at: Date | null;
}

const insertSession = (client: PoolClient, session: NewSession) =>
  client.query(
    `INSERT INTO identity.session (session_id, user_id, token_hash, created_at, last_seen_at, expires_at, rotated_from) VALUES ($1, $2, $3, $4, $4, $5, $6)`,
    [session.sessionId, session.userId, Buffer.from(session.tokenHash), session.createdAt, session.expiresAt, session.rotatedFrom],
  );

export class PostgresSessionStore implements SessionStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit?: TransactionalAudit,
  ) {}

  async insertWithinLimit(session: NewSession, maxLive: number, audit?: AuditRecord): Promise<{ readonly revokedForLimit: number }> {
    return inTransaction(this.pool, async (client) => {
      // one login at a time per user, so two logins cannot both see room
      await client.query('SELECT 1 FROM identity.app_user WHERE user_id = $1 FOR UPDATE', [session.userId]);
      await insertSession(client, session);
      if (audit !== undefined) await this.audit!.recordWithin(client, audit);
      const revoked = await client.query(
        `WITH live AS (
           SELECT session_id, row_number() OVER (ORDER BY created_at DESC, session_id DESC) AS newest
             FROM identity.session WHERE user_id = $1 AND revoked_at IS NULL)
         UPDATE identity.session SET revoked_at = $2, revoked_reason = 'device_limit'
          WHERE session_id IN (SELECT session_id FROM live WHERE newest > $3)`,
        [session.userId, session.createdAt, maxLive],
      );
      return { revokedForLimit: revoked.rowCount ?? 0 };
    });
  }

  async findByTokenHash(tokenHash: Uint8Array): Promise<SessionRecord | null> {
    const { rows } = await this.pool.query<SessionRow>(
      'SELECT session_id, user_id, token_hash, created_at, last_seen_at, expires_at, revoked_at, revoked_reason, rotated_from, stepped_up_at FROM identity.session WHERE token_hash = $1',
      [Buffer.from(tokenHash)],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : { sessionId: row.session_id, userId: row.user_id, tokenHash: row.token_hash, createdAt: row.created_at, lastSeenAt: row.last_seen_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, revokedReason: row.revoked_reason, rotatedFrom: row.rotated_from, steppedUpAt: row.stepped_up_at };
  }

  async recordStepUp(sessionId: string, at: Date): Promise<boolean> {
    const done = await this.pool.query('UPDATE identity.session SET stepped_up_at = $2 WHERE session_id = $1 AND revoked_at IS NULL AND expires_at > $2', [sessionId, at]);
    return (done.rowCount ?? 0) > 0;
  }

  async touch(sessionId: string, at: Date): Promise<void> {
    await this.pool.query('UPDATE identity.session SET last_seen_at = $2 WHERE session_id = $1 AND revoked_at IS NULL', [sessionId, at]);
  }

  async revoke(sessionId: string, reason: SessionRevocation, at: Date): Promise<boolean> {
    const done = await this.pool.query('UPDATE identity.session SET revoked_at = $2, revoked_reason = $3 WHERE session_id = $1 AND revoked_at IS NULL', [sessionId, at, reason]);
    return (done.rowCount ?? 0) > 0;
  }

  async rotate(oldSessionId: string, replacement: NewSession, at: Date): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const ended = await client.query(`UPDATE identity.session SET revoked_at = $2, revoked_reason = 'rotated' WHERE session_id = $1 AND revoked_at IS NULL AND expires_at > $2`, [oldSessionId, at]);
      if (ended.rowCount === 0) return false;
      await insertSession(client, replacement);
      return true;
    });
  }
}

export class PostgresOneTimeTokenStore implements OneTimeTokenStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  async issue(token: { readonly tokenId: string; readonly userId: string; readonly purpose: OneTimeTokenPurpose; readonly tokenHash: Uint8Array; readonly createdAt: Date; readonly expiresAt: Date }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      await client.query(`UPDATE identity.one_time_token SET superseded_at = $3 WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND superseded_at IS NULL`, [token.userId, token.purpose, token.createdAt]);
      await client.query(
        `INSERT INTO identity.one_time_token (token_id, user_id, purpose, token_hash, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [token.tokenId, token.userId, token.purpose, Buffer.from(token.tokenHash), token.createdAt, token.expiresAt],
      );
    });
  }

  async verifyEmail(tokenHash: Uint8Array, at: Date, audit: AuditFor): Promise<{ readonly userId: string } | null> {
    return inTransaction(this.pool, async (client) => {
      const spent = await consumeOn(client, tokenHash, 'email_verification', at);
      if (spent === null) return null;
      await client.query('UPDATE identity.app_user SET email_verified_at = COALESCE(email_verified_at, $2) WHERE user_id = $1', [spent.userId, at]);
      await this.audit.recordWithin(client, audit(spent.userId));
      return spent;
    });
  }
}

const consumeOn = async (db: Pool | PoolClient, tokenHash: Uint8Array, purpose: OneTimeTokenPurpose, at: Date): Promise<{ readonly userId: string } | null> => {
  const { rows } = await db.query<{ user_id: string }>(
    `UPDATE identity.one_time_token SET used_at = $3
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND superseded_at IS NULL AND expires_at > $3
      RETURNING user_id`,
    [Buffer.from(tokenHash), purpose, at],
  );
  return rows[0] === undefined ? null : { userId: rows[0].user_id };
};

const replaceCredential = (client: PoolClient, userId: string, credential: StoredCredential, at: Date) =>
  client.query('UPDATE identity.credential SET algorithm = $2, n = $3, r = $4, p = $5, key_length = $6, salt = $7, hash = $8, changed_at = $9 WHERE user_id = $1', [userId, ...credentialColumns(credential), at]);

const revokeSessions = async (client: PoolClient, userId: string, at: Date, reason: SessionRevocation, except: string | null): Promise<number> =>
  (
    await client.query(`UPDATE identity.session SET revoked_at = $2, revoked_reason = $3 WHERE user_id = $1 AND revoked_at IS NULL AND ($4::uuid IS NULL OR session_id <> $4::uuid)`, [userId, at, reason, except])
  ).rowCount ?? 0;

/** A password that changes makes every recovery code issued before it worthless. */
const supersedeRecoveryTokens = (client: PoolClient, userId: string, at: Date) =>
  client.query(`UPDATE identity.one_time_token SET superseded_at = $2 WHERE user_id = $1 AND purpose = 'password_recovery' AND used_at IS NULL AND superseded_at IS NULL`, [userId, at]);

export class PostgresCredentialStore implements CredentialStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  async replaceAndRevoke(change: { readonly userId: string; readonly credential: StoredCredential; readonly at: Date; readonly exceptSessionId: string | null; readonly reason: SessionRevocation; readonly audit: AuditRecord }): Promise<{ readonly revoked: number }> {
    return inTransaction(this.pool, async (client) => {
      await replaceCredential(client, change.userId, change.credential, change.at);
      const revoked = await revokeSessions(client, change.userId, change.at, change.reason, change.exceptSessionId);
      await supersedeRecoveryTokens(client, change.userId, change.at);
      await this.audit.recordWithin(client, change.audit);
      return { revoked };
    });
  }

  async resetWithToken(change: { readonly tokenHash: Uint8Array; readonly credential: StoredCredential; readonly at: Date; readonly audit: AuditFor }): Promise<{ readonly userId: string; readonly revoked: number } | null> {
    return inTransaction(this.pool, async (client) => {
      const spent = await consumeOn(client, change.tokenHash, 'password_recovery', change.at);
      if (spent === null) return null;
      await replaceCredential(client, spent.userId, change.credential, change.at);
      const revoked = await revokeSessions(client, spent.userId, change.at, 'password_reset', null);
      await supersedeRecoveryTokens(client, spent.userId, change.at);
      await this.audit.recordWithin(client, change.audit(spent.userId));
      return { userId: spent.userId, revoked };
    });
  }

  async revokeAll(userId: string, at: Date, reason: SessionRevocation, audit: AuditRecord): Promise<number> {
    return inTransaction(this.pool, async (client) => {
      const revoked = await revokeSessions(client, userId, at, reason, null);
      await this.audit.recordWithin(client, audit);
      return revoked;
    });
  }
}

/** What an administrator is shown as a change to an account. A sign-in or a password is the person's own, and is not. */
const LISTED_CHANGES: readonly string[] = ['PersonInvited', 'RoleAssigned', 'RoleRemoved', 'SubjectAssigned', 'SubjectRemoved', 'FirstAdminGranted', 'AccountBlocked', 'AccountUnblocked', 'SignedOutByAdministrator', 'PasswordResetSent', 'AccountDeleted'];

const anotherAdmin = async (client: PoolClient, userId: string): Promise<boolean> =>
  (await client.query(`SELECT 1 FROM identity.app_user u JOIN identity.credential c USING (user_id) WHERE $1 = ANY(u.roles) AND u.disabled_at IS NULL AND u.user_id <> $2 LIMIT 1`, [ROLES.admin, userId])).rowCount !== 0;

export class PostgresAccountStore implements AccountStore {
  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  /** Locks the administrators, in one order, then the person: two changes that would between them leave none run one after the other. */
  private async target(client: PoolClient, userId: string): Promise<{ readonly roles: readonly string[]; readonly disabled_at: Date | null } | undefined> {
    await client.query('SELECT user_id FROM identity.app_user WHERE $1 = ANY(roles) ORDER BY user_id FOR UPDATE', [ROLES.admin]);
    const { rows } = await client.query<{ roles: string[]; disabled_at: Date | null }>('SELECT roles, disabled_at FROM identity.app_user WHERE user_id = $1 FOR UPDATE', [userId]);
    return rows[0];
  }

  async block(change: { readonly actorId: string; readonly userId: string; readonly at: Date; readonly audit: AuditRecord }): Promise<AccountOutcome> {
    return inTransaction(this.pool, async (client) => {
      const target = await this.target(client, change.userId);
      if (target === undefined) return 'not_found';
      if (change.userId === change.actorId) return 'self';
      if (target.disabled_at !== null) return 'unchanged';
      if (target.roles.includes(ROLES.admin) && !(await anotherAdmin(client, change.userId))) return 'last_admin';
      await client.query('UPDATE identity.app_user SET disabled_at = $2 WHERE user_id = $1', [change.userId, change.at]);
      await revokeSessions(client, change.userId, change.at, 'disabled', null);
      await client.query('UPDATE identity.one_time_token SET superseded_at = $2 WHERE user_id = $1 AND used_at IS NULL AND superseded_at IS NULL', [change.userId, change.at]);
      await this.audit.recordWithin(client, change.audit);
      return 'done';
    });
  }

  async unblock(change: { readonly userId: string; readonly audit: AuditRecord }): Promise<AccountOutcome> {
    return inTransaction(this.pool, async (client) => {
      const target = await this.target(client, change.userId);
      if (target === undefined) return 'not_found';
      if (target.disabled_at === null) return 'unchanged';
      await client.query('UPDATE identity.app_user SET disabled_at = NULL WHERE user_id = $1', [change.userId]);
      await this.audit.recordWithin(client, change.audit);
      return 'done';
    });
  }

  async erase(change: { readonly actorId: string | null; readonly userId: string; readonly audit: AuditRecord }): Promise<AccountOutcome> {
    return inTransaction(this.pool, async (client) => {
      const target = await this.target(client, change.userId);
      if (target === undefined) return 'not_found';
      if (change.userId === change.actorId) return 'self';
      if (target.roles.includes(ROLES.admin) && !(await anotherAdmin(client, change.userId))) return 'last_admin';
      await this.audit.recordWithin(client, change.audit);
      await client.query('SELECT platform.erase_person($1)', [change.userId]);
      return 'done';
    });
  }

  async claimReminders(createdBefore: Date, at: Date): Promise<ReadonlyArray<{ readonly userId: string; readonly email: string }>> {
    // marked before anything is sent, so that two processes, or a message that fails, never send a second one
    const { rows } = await this.pool.query<{ user_id: string; email: string }>(
      `UPDATE identity.app_user SET unconfirmed_reminded_at = $3
        WHERE user_id IN (SELECT user_id FROM identity.app_user
                           WHERE email_verified_at IS NULL AND unconfirmed_reminded_at IS NULL AND disabled_at IS NULL AND created_at < $1 AND roles = ARRAY[$2]::text[]
                           ORDER BY created_at LIMIT 500 FOR UPDATE SKIP LOCKED)
          AND unconfirmed_reminded_at IS NULL
        RETURNING user_id, email`,
      [createdBefore, ROLES.learner, at],
    );
    return rows.map((row) => ({ userId: row.user_id, email: row.email }));
  }

  async unconfirmed(createdBefore: Date, remindedBefore: Date): Promise<ReadonlyArray<{ readonly userId: string; readonly email: string }>> {
    // a blocked account is not reminded, and goes by its age alone
    const { rows } = await this.pool.query<{ user_id: string; email_normalized: string }>(
      `SELECT user_id, email_normalized FROM identity.app_user
        WHERE email_verified_at IS NULL AND created_at < $1 AND (unconfirmed_reminded_at <= $3 OR disabled_at IS NOT NULL) AND roles = ARRAY[$2]::text[]
        ORDER BY created_at LIMIT 500`,
      [createdBefore, ROLES.learner, remindedBefore],
    );
    return rows.map((row) => ({ userId: row.user_id, email: row.email_normalized }));
  }
}

/** Held across the check for an administrator and the grant, so two operators running the bootstrap at once cannot both find none. */
const FIRST_ADMIN_LOCK = 8_100_001;

export class PostgresRoleStore implements RoleStore {
  async list(): Promise<readonly PersonRow[]> {
    const { rows } = await this.pool.query<{ user_id: string; email: string; roles: string[]; subjects: string[]; disabled_at: Date | null; email_verified_at: Date | null; invited: boolean; invitation_expires_at: Date | null; signed_in_at: Date | null }>(
      `SELECT u.user_id, u.email, u.roles, u.subjects, u.disabled_at, u.email_verified_at,
              NOT EXISTS (SELECT 1 FROM identity.credential c WHERE c.user_id = u.user_id) AS invited,
              (SELECT t.expires_at FROM identity.one_time_token t WHERE t.user_id = u.user_id AND t.purpose = 'invitation' AND t.used_at IS NULL AND t.superseded_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS invitation_expires_at,
              (SELECT max(s.created_at) FROM identity.session s WHERE s.user_id = u.user_id AND s.rotated_from IS NULL) AS signed_in_at
         FROM identity.app_user u ORDER BY u.email_normalized`,
    );
    return rows.map((row) => ({ userId: row.user_id, email: row.email, roles: row.roles, subjects: row.subjects, disabled: row.disabled_at !== null, invited: row.invited, invitationExpiresAt: row.invitation_expires_at?.toISOString() ?? null, confirmed: row.email_verified_at !== null, lastSignedInAt: row.signed_in_at?.toISOString() ?? null }));
  }

  async recentChanges(limit: number): Promise<readonly AccountChange[]> {
    // the target of a change is a person, followed by a colon and the role or subject where it is of one
    const { rows } = await this.pool.query<{ occurred_at: Date; action: string; target_id: string; principal_kind: string; by_email: string | null; person_email: string | null }>(
      `SELECT a.occurred_at, a.action, a.target_id, a.principal_kind, actor.email AS by_email, person.email AS person_email
         FROM platform.audit_record a
         LEFT JOIN identity.app_user actor ON actor.user_id::text = a.principal_id
         LEFT JOIN identity.app_user person ON person.user_id::text = split_part(a.target_id, ':', 1)
        WHERE a.target_context = 'identity' AND a.action = ANY($1::text[])
          -- a student who deleted their own account changed nobody else's
          AND NOT (a.action = 'AccountDeleted' AND a.principal_id = a.target_id)
        ORDER BY a.occurred_at DESC, a.audit_record_id DESC LIMIT $2`,
      [[...LISTED_CHANGES], limit],
    );
    return rows.map((row) => ({ at: row.occurred_at.toISOString(), action: row.action, value: row.target_id.split(':')[1] ?? null, by: row.by_email, bySystem: row.principal_kind === 'system', person: row.person_email }));
  }

  constructor(
    private readonly pool: Pool,
    private readonly audit: TransactionalAudit,
  ) {}

  async change(change: { readonly actorId: string; readonly email: string; readonly role: string; readonly operation: RoleOperation; readonly audit: AuditFor }): Promise<RoleChangeOutcome> {
    return inTransaction(this.pool, async (client) => {
      // Removing an admin: every admin row is locked first, in one order, so two removals of two admins run one after the other and the second sees what the first did.
      if (change.operation === 'remove' && change.role === ROLES.admin) await client.query('SELECT user_id FROM identity.app_user WHERE $1 = ANY(roles) ORDER BY user_id FOR UPDATE', [ROLES.admin]);
      const { rows } = await client.query<{ user_id: string; roles: string[]; disabled_at: Date | null }>('SELECT user_id, roles, disabled_at FROM identity.app_user WHERE email_normalized = $1 FOR UPDATE', [change.email]);
      const target = rows[0];
      if (target === undefined) return { status: 'not_found' };
      // what is one's own may be added to and never taken from
      if (target.user_id === change.actorId && change.operation === 'remove') return { status: 'self' };
      const held = target.roles.includes(change.role);
      if (change.operation === 'assign') {
        if (held) return { status: 'unchanged', userId: target.user_id, roles: target.roles };
        const updated = await client.query<{ roles: string[] }>('UPDATE identity.app_user SET roles = array_append(roles, $2) WHERE user_id = $1 RETURNING roles', [target.user_id, change.role]);
        await this.audit.recordWithin(client, change.audit(target.user_id));
        return { status: 'changed', userId: target.user_id, roles: updated.rows[0]!.roles };
      }
      if (!held) return { status: 'unchanged', userId: target.user_id, roles: target.roles };
      if (target.roles.length === 1) return { status: 'last_role' };
      if (change.role === ROLES.admin && target.disabled_at === null) {
        const others = await client.query(`SELECT 1 FROM identity.app_user u JOIN identity.credential c USING (user_id) WHERE $1 = ANY(u.roles) AND u.disabled_at IS NULL AND u.user_id <> $2 LIMIT 1`, [ROLES.admin, target.user_id]);
        if (others.rowCount === 0) return { status: 'last_admin' };
      }
      const updated = await client.query<{ roles: string[] }>('UPDATE identity.app_user SET roles = array_remove(roles, $2) WHERE user_id = $1 RETURNING roles', [target.user_id, change.role]);
      await this.audit.recordWithin(client, change.audit(target.user_id));
      return { status: 'changed', userId: target.user_id, roles: updated.rows[0]!.roles };
    });
  }

  async changeSubject(change: { readonly actorId: string; readonly email: string; readonly subject: string; readonly operation: RoleOperation; readonly audit: AuditFor }): Promise<SubjectChangeOutcome> {
    return inTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{ user_id: string; subjects: string[] }>('SELECT user_id, subjects FROM identity.app_user WHERE email_normalized = $1 FOR UPDATE', [change.email]);
      const target = rows[0];
      if (target === undefined) return { status: 'not_found' };
      if (target.user_id === change.actorId && change.operation === 'remove') return { status: 'self' };
      const held = target.subjects.includes(change.subject);
      if (held === (change.operation === 'assign')) return { status: 'unchanged', userId: target.user_id, subjects: target.subjects };
      const updated = await client.query<{ subjects: string[] }>(
        change.operation === 'assign' ? 'UPDATE identity.app_user SET subjects = array_append(subjects, $2) WHERE user_id = $1 RETURNING subjects' : 'UPDATE identity.app_user SET subjects = array_remove(subjects, $2) WHERE user_id = $1 RETURNING subjects',
        [target.user_id, change.subject],
      );
      await this.audit.recordWithin(client, change.audit(target.user_id));
      return { status: 'changed', userId: target.user_id, subjects: updated.rows[0]!.subjects };
    });
  }

  async grantFirstAdmin(email: string, audit: AuditFor): Promise<FirstAdminOutcome> {
    return inTransaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [FIRST_ADMIN_LOCK]);
      const existing = await client.query('SELECT 1 FROM identity.app_user WHERE $1 = ANY(roles) AND disabled_at IS NULL LIMIT 1', [ROLES.admin]);
      if (existing.rowCount !== 0) return { status: 'admin_exists' };
      const { rows } = await client.query<{ user_id: string; email_verified_at: Date | null; roles: string[] }>('SELECT user_id, email_verified_at, roles FROM identity.app_user WHERE email_normalized = $1 FOR UPDATE', [email]);
      const target = rows[0];
      if (target === undefined) return { status: 'not_found' };
      if (target.email_verified_at === null) return { status: 'not_verified' };
      await client.query('UPDATE identity.app_user SET roles = array_append(roles, $2) WHERE user_id = $1', [target.user_id, ROLES.admin]);
      await this.audit.recordWithin(client, audit(target.user_id));
      return { status: 'granted', userId: target.user_id };
    });
  }
}

/** The addresses of these users, for another context's lists that say who did something. An id that is nobody's is left out. */
export async function personAt(pool: Pool, emailNormalized: string): Promise<{ readonly userId: string; readonly roles: readonly string[]; readonly disabled: boolean } | undefined> {
  const { rows } = await pool.query<{ user_id: string; roles: string[]; disabled: boolean }>('SELECT user_id, roles, disabled_at IS NOT NULL AS disabled FROM identity.app_user WHERE email_normalized = $1', [emailNormalized]);
  return rows[0] === undefined ? undefined : { userId: rows[0].user_id, roles: rows[0].roles, disabled: rows[0].disabled };
}

export async function emailsOf(pool: Pool, userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (userIds.length === 0) return new Map();
  const { rows } = await pool.query<{ user_id: string; email: string }>('SELECT user_id, email FROM identity.app_user WHERE user_id = ANY($1::uuid[])', [[...userIds]]);
  return new Map(rows.map((row) => [row.user_id, row.email]));
}
