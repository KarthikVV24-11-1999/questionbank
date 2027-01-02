import { ROLES } from '../../../../platform/auth/roles.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, policy, type ApplicationError, type AuthorizationPolicy } from '../authorization.js';
import type { AccountOutcome, AccountStore, AddressHash, ApplicationContext, AuditRecord, Clock, CredentialStore, IdentifierFactory, MailPort, OneTimeTokenStore, PasswordHasher, TokenFactory, UserStore, UserWithCredential } from '../ports.js';
import { issueAndMail, sendQuietly, type MailFailureReport } from './credential-handlers.js';

/**
 * What an administrator does to a whole account, and what a student does to their own.
 *
 * Nobody blocks or deletes themselves, or the last administrator who can sign in. Every change asks for the password again and is audited in its own transaction. An audit row names
 * a person by id; where it is about an address it holds the keyed hash of it and never the address, so that deleting an account leaves no address behind.
 */
export const BLOCK_PERSON_POLICY = policy('BlockPerson', [ROLES.admin], true);
export const UNBLOCK_PERSON_POLICY = policy('UnblockPerson', [ROLES.admin], true);
export const SIGN_OUT_PERSON_POLICY = policy('SignOutPerson', [ROLES.admin], true);
export const SEND_PASSWORD_RESET_POLICY = policy('SendPasswordReset', [ROLES.admin], true);
export const DELETE_PERSON_POLICY = policy('DeletePerson', [ROLES.admin], true);
export const DELETE_OWN_ACCOUNT_POLICY = policy('DeleteOwnAccount', [ROLES.learner]);
export const REMOVE_UNCONFIRMED_POLICY = policy('RemoveUnconfirmedAccounts', [ROLES.system]);

/** How long an address may stay unconfirmed before the account is removed. */
export const UNCONFIRMED_FOR_MS = 7 * 24 * 3_600_000;
/** When the one reminder goes, and so how long the person has from it: two days, however late it was sent. */
export const REMIND_AFTER_MS = 5 * 24 * 3_600_000;
export const NOTICE_MS = UNCONFIRMED_FOR_MS - REMIND_AFTER_MS;

const NOT_FOUND = applicationError('NotFound', 'USER_NOT_FOUND', 'There is no such account.');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const REFUSED: Readonly<Partial<Record<AccountOutcome, ApplicationError>>> = {
  not_found: NOT_FOUND,
  self: applicationError('RuleViolation', 'OWN_ACCOUNT', 'Another administrator does that to your account.'),
  last_admin: applicationError('RuleViolation', 'LAST_ADMIN', 'The last administrator cannot be removed.'),
};

interface Deps {
  readonly users: UserStore;
  readonly clock: Clock;
}

const record = (context: ApplicationContext, action: string, userId: string, at: Date, justification?: string): AuditRecord => ({
  principal: context.principal,
  action,
  targetContext: 'identity',
  targetType: 'User',
  targetId: userId,
  correlationId: context.correlationId,
  occurredAt: at,
  ...(justification === undefined ? {} : { justification }),
});

/** The policy, then the person named, for every command about one. */
async function about(deps: Deps, declared: AuthorizationPolicy, userId: unknown, context: ApplicationContext): Promise<Result<UserWithCredential, ApplicationError>> {
  const permitted = authorize(declared, context);
  if (!permitted.ok) return err(permitted.error);
  const found = typeof userId === 'string' && UUID.test(userId) ? await deps.users.findById(userId) : null;
  return found === null ? err(NOT_FOUND) : ok(found);
}

const answered = (outcome: AccountOutcome): Result<{ readonly done: true }, ApplicationError> => {
  const refusal = REFUSED[outcome];
  return refusal === undefined ? ok({ done: true }) : err(refusal);
};

export class BlockPersonHandler {
  readonly name = 'BlockPerson';
  readonly policy = BLOCK_PERSON_POLICY;

  constructor(private readonly deps: Deps & { readonly accounts: AccountStore }) {}

  async handle(command: { readonly userId: unknown }, context: ApplicationContext): Promise<Result<{ readonly done: true }, ApplicationError>> {
    const found = await about(this.deps, this.policy, command.userId, context);
    if (!found.ok) return err(found.error);
    const { userId } = found.value.user;
    const now = this.deps.clock.now();
    return answered(await this.deps.accounts.block({ actorId: context.principal.id, userId, at: now, audit: record(context, 'AccountBlocked', userId, now) }));
  }
}

export class UnblockPersonHandler {
  readonly name = 'UnblockPerson';
  readonly policy = UNBLOCK_PERSON_POLICY;

  constructor(private readonly deps: Deps & { readonly accounts: AccountStore }) {}

  async handle(command: { readonly userId: unknown }, context: ApplicationContext): Promise<Result<{ readonly done: true }, ApplicationError>> {
    const found = await about(this.deps, this.policy, command.userId, context);
    if (!found.ok) return err(found.error);
    const { userId } = found.value.user;
    return answered(await this.deps.accounts.unblock({ userId, audit: record(context, 'AccountUnblocked', userId, this.deps.clock.now()) }));
  }
}

export class SignOutPersonHandler {
  readonly name = 'SignOutPerson';
  readonly policy = SIGN_OUT_PERSON_POLICY;

  constructor(private readonly deps: Deps & { readonly credentials: CredentialStore }) {}

  async handle(command: { readonly userId: unknown }, context: ApplicationContext): Promise<Result<{ readonly done: true }, ApplicationError>> {
    const found = await about(this.deps, this.policy, command.userId, context);
    if (!found.ok) return err(found.error);
    const { userId } = found.value.user;
    const now = this.deps.clock.now();
    await this.deps.credentials.revokeAll(userId, now, 'logout_all', record(context, 'SignedOutByAdministrator', userId, now));
    return ok({ done: true });
  }
}

export class SendPasswordResetHandler {
  readonly name = 'SendPasswordReset';
  readonly policy = SEND_PASSWORD_RESET_POLICY;

  constructor(
    private readonly deps: Deps & {
      readonly credentials: CredentialStore;
      readonly oneTime: OneTimeTokenStore;
      readonly tokens: TokenFactory;
      readonly identifiers: IdentifierFactory;
      readonly mail: MailPort;
      readonly mailFailed?: MailFailureReport;
      readonly publicUrl?: string | undefined;
      readonly studioUrl?: string | undefined;
      readonly audit: (record: AuditRecord) => Promise<void>;
    },
  ) {}

  /** The message a person would have asked for themselves. It opens Studio for staff and the student app for a student. */
  async handle(command: { readonly userId: unknown }, context: ApplicationContext): Promise<Result<{ readonly sent: boolean }, ApplicationError>> {
    const found = await about(this.deps, this.policy, command.userId, context);
    if (!found.ok) return err(found.error);
    const { user, credential } = found.value;
    if (credential === null) return err(applicationError('Conflict', 'INVITATION_OPEN', 'That person has not chosen a password yet. Send the invitation again instead.'));
    if (user.disabledAt !== null) return err(applicationError('RuleViolation', 'ACCOUNT_BLOCKED', 'That account is blocked.'));
    const now = this.deps.clock.now();
    await this.deps.audit(record(context, 'PasswordResetSent', user.userId, now));
    const staff = user.roles.some((role) => role !== ROLES.learner);
    let sent = true;
    await issueAndMail({ ...this.deps, publicUrl: staff ? (this.deps.studioUrl ?? this.deps.publicUrl) : this.deps.publicUrl }, user, 'password_recovery', now, {
      report: (failure) => {
        sent = false;
        this.deps.mailFailed?.(failure);
      },
      correlationId: context.correlationId,
    });
    return ok({ sent });
  }
}

export class DeletePersonHandler {
  readonly name = 'DeletePerson';
  readonly policy = DELETE_PERSON_POLICY;

  constructor(private readonly deps: Deps & { readonly accounts: AccountStore; readonly addressHash: AddressHash }) {}

  /** The administrator types the person's address to confirm, and the server holds them to it: a row chosen by mistake is not deleted by one press. */
  async handle(command: { readonly userId: unknown; readonly email: unknown }, context: ApplicationContext): Promise<Result<{ readonly done: true }, ApplicationError>> {
    const found = await about(this.deps, this.policy, command.userId, context);
    if (!found.ok) return err(found.error);
    const { user } = found.value;
    if (typeof command.email !== 'string' || command.email.trim().toLowerCase() !== user.emailNormalized) return err(applicationError('Validation', 'EMAIL_DOES_NOT_MATCH', 'That is not the address of this account.'));
    const now = this.deps.clock.now();
    return answered(await this.deps.accounts.erase({ actorId: context.principal.id, userId: user.userId, audit: record(context, 'AccountDeleted', user.userId, now, this.deps.addressHash(user.emailNormalized)) }));
  }
}

export class DeleteOwnAccountHandler {
  readonly name = 'DeleteOwnAccount';
  readonly policy = DELETE_OWN_ACCOUNT_POLICY;

  constructor(private readonly deps: Deps & { readonly accounts: AccountStore; readonly addressHash: AddressHash; readonly hasher: PasswordHasher }) {}

  /** A student's own account, with the password typed again. A member of staff's is deleted by an administrator. */
  async handle(command: { readonly password: unknown }, context: ApplicationContext): Promise<Result<{ readonly done: true }, ApplicationError>> {
    const found = await about(this.deps, this.policy, context.principal.id, context);
    if (!found.ok) return err(found.error);
    const { user, credential } = found.value;
    if (user.roles.some((role) => role !== ROLES.learner)) return err(applicationError('RuleViolation', 'STAFF_ACCOUNT', 'A member of staff is deleted by an administrator.'));
    const wrong = applicationError('Authentication', 'PASSWORD_WRONG', 'That password is not right.');
    if (credential === null || typeof command.password !== 'string' || command.password.length > 1024) return err(wrong);
    if (!(await this.deps.hasher.verify(command.password, credential))) return err(wrong);
    const now = this.deps.clock.now();
    return answered(await this.deps.accounts.erase({ actorId: null, userId: user.userId, audit: record(context, 'AccountDeleted', user.userId, now, this.deps.addressHash(user.emailNormalized)) }));
  }
}

export class RemoveUnconfirmedAccountsHandler {
  readonly name = 'RemoveUnconfirmedAccounts';
  readonly policy = REMOVE_UNCONFIRMED_POLICY;

  constructor(private readonly deps: { readonly accounts: AccountStore; readonly addressHash: AddressHash; readonly clock: Clock }) {}

  async handle(_command: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly removed: number }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const now = this.deps.clock.now();
    let removed = 0;
    for (const account of await this.deps.accounts.unconfirmed(new Date(now.getTime() - UNCONFIRMED_FOR_MS), new Date(now.getTime() - NOTICE_MS))) {
      const outcome = await this.deps.accounts.erase({ actorId: null, userId: account.userId, audit: record(context, 'UnconfirmedAccountRemoved', account.userId, now, this.deps.addressHash(account.email)) });
      if (outcome === 'done') removed += 1;
    }
    return ok({ removed });
  }
}

export class RemindUnconfirmedAccountsHandler {
  readonly name = 'RemindUnconfirmedAccounts';
  readonly policy = REMOVE_UNCONFIRMED_POLICY;

  constructor(
    private readonly deps: {
      readonly accounts: AccountStore;
      readonly clock: Clock;
      readonly oneTime: OneTimeTokenStore;
      readonly tokens: TokenFactory;
      readonly identifiers: IdentifierFactory;
      readonly mail: MailPort;
      readonly mailFailed?: MailFailureReport;
      readonly publicUrl?: string | undefined;
    },
  ) {}

  /** One message to each student who has not confirmed their address, before their account goes, with a fresh link that works until then. */
  async handle(_command: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly reminded: number }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const now = this.deps.clock.now();
    const due = await this.deps.accounts.claimReminders(new Date(now.getTime() - REMIND_AFTER_MS), now);
    for (const { userId, email } of due) {
      const token = this.deps.tokens.newToken();
      await this.deps.oneTime.issue({ tokenId: this.deps.identifiers.next(), userId, purpose: 'email_verification', tokenHash: this.deps.tokens.hashToken(token), createdAt: now, expiresAt: new Date(now.getTime() + NOTICE_MS) });
      const link = this.deps.publicUrl === undefined ? '' : ` Or open ${this.deps.publicUrl}/#verify=${token}`;
      await sendQuietly(
        this.deps.mail,
        {
          to: email,
          purpose: 'email_verification',
          subject: 'Confirm your email address, or your account will be removed',
          body: `Your account and the practice in it will be removed in 2 days unless you confirm your email address. Your confirmation code is ${token}. It works once, for 2 days.${link}`,
        },
        { report: this.deps.mailFailed, correlationId: context.correlationId },
      );
    }
    return ok({ reminded: due.length });
  }
}
