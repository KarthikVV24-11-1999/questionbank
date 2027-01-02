import { ROLES } from '../../../../platform/auth/roles.js';
import { normalizeEmail } from '../../domain/email.js';
import { err, ok, type Result } from '../../domain/result.js';
import { ONE_TIME_TOKEN_TTL_MS } from '../../domain/session-policy.js';
import { isSubject } from '../../domain/subjects.js';
import type { User } from '../../domain/user.js';
import { applicationError, authorize, policy, type ApplicationError } from '../authorization.js';
import { describeRefusal, type PasswordScreen } from '../password-screen.js';
import type { AddressHash, ApplicationContext, AuditRecord, Clock, IdentifierFactory, InvitationStore, MailPort, OneTimeTokenStore, PasswordHasher, TokenFactory, UserStore } from '../ports.js';
import { TOKEN_INVALID, type MailFailureReport } from './credential-handlers.js';
import { ASSIGNABLE_ROLES } from './role-handlers.js';

/**
 * Staff are added, and do not sign up: an administrator names the address, the roles and the subjects, and the person is sent one message with a link to choose a password.
 * A person added this way holds only staff roles, so the student app never asks them which exam they are preparing for.
 */
export const INVITE_PERSON_POLICY = policy('InvitePerson', [ROLES.admin], true);
export const SEND_INVITATION_AGAIN_POLICY = policy('SendInvitationAgain', [ROLES.admin], true);
export const ACCEPT_INVITATION_POLICY = policy('AcceptInvitation', [ROLES.guest]);
export const SHOW_INVITATION_POLICY = policy('ShowInvitation', [ROLES.guest]);

export const INVITABLE_ROLES: readonly string[] = Object.freeze(ASSIGNABLE_ROLES.filter((role) => role !== ROLES.learner));

const isInvitable = (value: unknown): value is string => typeof value === 'string' && INVITABLE_ROLES.includes(value);

interface Sending {
  readonly oneTime: OneTimeTokenStore;
  readonly tokens: TokenFactory;
  readonly identifiers: IdentifierFactory;
  readonly mail: MailPort;
  readonly mailFailed?: MailFailureReport;
  /** Where the link opens. Staff work in Studio, so it is Studio's address. */
  readonly studioUrl?: string | undefined;
}

/** `false` where the message did not go: the account is there and the administrator is told, so that they can send it again. */
async function send(deps: Sending, userId: string, email: string, now: Date, correlationId: string): Promise<boolean> {
  const token = deps.tokens.newToken();
  await deps.oneTime.issue({ tokenId: deps.identifiers.next(), userId, purpose: 'invitation', tokenHash: deps.tokens.hashToken(token), createdAt: now, expiresAt: new Date(now.getTime() + ONE_TIME_TOKEN_TTL_MS.invitation) });
  const link = deps.studioUrl === undefined ? `code=${token}` : `${deps.studioUrl}/#invite=${token}`;
  try {
    await deps.mail.send({ to: email, purpose: 'invitation', subject: 'You have been added to Question Bank Studio', body: `An administrator has added you to Question Bank Studio. Choose your password here:\n\n${link}\n\nThe link works once, for 7 days.` });
    return true;
  } catch (cause) {
    deps.mailFailed?.({ purpose: 'invitation', correlationId, reason: cause instanceof Error ? cause.message.slice(0, 200) : 'unknown' });
    return false;
  }
}

const listOf = (value: unknown): readonly unknown[] | null => (Array.isArray(value) && value.length <= 16 ? [...new Set<unknown>(value)] : null);

export class InvitePersonHandler {
  readonly name = 'InvitePerson';
  readonly policy = INVITE_PERSON_POLICY;

  constructor(private readonly deps: Sending & { readonly invitations: InvitationStore; readonly clock: Clock; readonly addressHash: AddressHash }) {}

  async handle(command: { readonly email: unknown; readonly roles: unknown; readonly subjects: unknown }, context: ApplicationContext): Promise<Result<{ readonly userId: string; readonly sent: boolean }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const email = normalizeEmail(command.email);
    if (!email.ok) return err(applicationError('Validation', email.error, 'That is not an email address.'));
    const roles = listOf(command.roles);
    if (roles === null || roles.length === 0 || !roles.every(isInvitable)) return err(applicationError('Validation', 'ROLE_NOT_ASSIGNABLE', 'Choose at least one staff role.'));
    const subjects = listOf(command.subjects ?? []);
    if (subjects === null || !subjects.every(isSubject)) return err(applicationError('Validation', 'SUBJECT_NOT_KNOWN', 'That is not a subject there are questions in.'));

    const now = this.deps.clock.now();
    const user: User = Object.freeze({ userId: this.deps.identifiers.next(), email: email.value, emailNormalized: email.value, emailVerifiedAt: null, roles, subjects, disabledAt: null, createdAt: now });
    const audit = (action: string, targetType: string, targetId: string): AuditRecord => ({ principal: context.principal, action, targetContext: 'identity', targetType, targetId, correlationId: context.correlationId, occurredAt: now });
    const invited = await this.deps.invitations.invite(user, [
      { ...audit('PersonInvited', 'User', user.userId), justification: this.deps.addressHash(user.emailNormalized) },
      ...roles.map((role) => audit('RoleAssigned', 'UserRole', `${user.userId}:${role}`)),
      ...subjects.map((subject) => audit('SubjectAssigned', 'UserSubject', `${user.userId}:${subject}`)),
    ]);
    if (!invited) return err(applicationError('Conflict', 'ACCOUNT_EXISTS', 'That address already has an account.'));
    return ok({ userId: user.userId, sent: await send(this.deps, user.userId, user.email, now, context.correlationId) });
  }
}

export class SendInvitationAgainHandler {
  readonly name = 'SendInvitationAgain';
  readonly policy = SEND_INVITATION_AGAIN_POLICY;

  constructor(private readonly deps: Sending & { readonly users: UserStore; readonly clock: Clock }) {}

  /** A new link, which replaces the one before it. Only for somebody who has not yet chosen a password. */
  async handle(command: { readonly userId: unknown }, context: ApplicationContext): Promise<Result<{ readonly sent: boolean }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const found = typeof command.userId === 'string' && /^[0-9a-f-]{36}$/iu.test(command.userId) ? await this.deps.users.findById(command.userId) : null;
    if (found === null) return err(applicationError('NotFound', 'USER_NOT_FOUND', 'There is no such account.'));
    if (found.credential !== null) return err(applicationError('Conflict', 'INVITATION_TAKEN', 'That person has already chosen a password.'));
    if (found.user.disabledAt !== null) return err(applicationError('RuleViolation', 'ACCOUNT_BLOCKED', 'That account is blocked.'));
    return ok({ sent: await send(this.deps, found.user.userId, found.user.email, this.deps.clock.now(), context.correlationId) });
  }
}

export class AcceptInvitationHandler {
  readonly name = 'AcceptInvitation';
  readonly policy = ACCEPT_INVITATION_POLICY;

  constructor(private readonly deps: { readonly invitations: InvitationStore; readonly hasher: PasswordHasher; readonly screen: PasswordScreen; readonly tokens: TokenFactory; readonly clock: Clock }) {}

  /** Answers with the address, to whoever holds the code sent to it, so that the page can sign them straight in. */
  async handle(command: { readonly token: unknown; readonly newPassword: unknown }, context: ApplicationContext): Promise<Result<{ readonly email: string }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const next = await this.deps.screen.check(command.newPassword, { action: 'reset', correlationId: context.correlationId });
    if (!next.ok) return err(applicationError('Validation', next.error, describeRefusal(next.error)));
    if (typeof command.token !== 'string' || command.token.length === 0 || command.token.length > 256) return err(TOKEN_INVALID);
    const now = this.deps.clock.now();
    const accepted = await this.deps.invitations.accept({
      tokenHash: this.deps.tokens.hashToken(command.token),
      credential: await this.deps.hasher.hash(next.value),
      at: now,
      audit: (userId) => ({ principal: context.principal, action: 'InvitationAccepted', targetContext: 'identity', targetType: 'User', targetId: userId, correlationId: context.correlationId, occurredAt: now }),
    });
    return accepted === null ? err(TOKEN_INVALID) : ok({ email: accepted.email });
  }
}

export class ShowInvitationHandler {
  readonly name = 'ShowInvitation';
  readonly policy = SHOW_INVITATION_POLICY;

  constructor(private readonly deps: { readonly invitations: InvitationStore; readonly tokens: TokenFactory; readonly clock: Clock }) {}

  /** Which account a link is for, to whoever holds the code sent to its address, so the page can say so before a password is chosen. Nothing is spent. */
  async handle(command: { readonly token: unknown }, context: ApplicationContext): Promise<Result<{ readonly email: string }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    if (typeof command.token !== 'string' || command.token.length === 0 || command.token.length > 256) return err(TOKEN_INVALID);
    const email = await this.deps.invitations.addressFor(this.deps.tokens.hashToken(command.token), this.deps.clock.now());
    return email === null ? err(TOKEN_INVALID) : ok({ email });
  }
}
