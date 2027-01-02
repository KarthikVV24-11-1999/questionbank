import type { DynamicModule } from '@nestjs/common';
import { ROLES } from '../../../platform/auth/roles.js';
import type { Pool } from 'pg';
import { Admission, type IdentityRouteLimits, type RefusalLog } from '../api/admission.js';
import { IdentityModule } from '../api/identity.module.js';
import type { PrincipalResolver } from '../api/identity.controller.js';
import { ChangePasswordHandler, LoginHandler, RegisterHandler, type MailFailureReport, RequestPasswordRecoveryHandler, ResetPasswordHandler } from '../application/handlers/credential-handlers.js';
import { AssignRoleHandler, AssignSubjectHandler, BootstrapFirstAdminHandler, ListPeopleHandler, ListRecentChangesHandler, RemoveRoleHandler, RemoveSubjectHandler } from '../application/handlers/role-handlers.js';
import { AcceptInvitationHandler, InvitePersonHandler, SendInvitationAgainHandler, ShowInvitationHandler } from '../application/handlers/invitation-handlers.js';
import { BlockPersonHandler, DeleteOwnAccountHandler, DeletePersonHandler, RemindUnconfirmedAccountsHandler, RemoveUnconfirmedAccountsHandler, SendPasswordResetHandler, SignOutPersonHandler, UnblockPersonHandler } from '../application/handlers/account-handlers.js';
import { keyedAddressHash } from '../infrastructure/address-hash.js';
import { LogoutAllHandler, LogoutHandler, RotateSessionHandler, SessionStatusHandler, StepUpHandler, WhoAmIHandler } from '../application/handlers/session-handlers.js';
import { RequestEmailVerificationHandler, VerifyEmailHandler } from '../application/handlers/verification-handlers.js';
import type { TransactionalAudit, BoundedRunner, BreachedPasswords, Clock, IdentifierFactory, MailPort, PasswordHasher, RateLimiter } from '../application/ports.js';
import { PasswordScreen } from '../application/password-screen.js';
import { SessionAuthenticator } from '../application/session-authenticator.js';
import { DirectoryMail, MemoryMail, UnconfiguredMail } from '../infrastructure/mail-adapters.js';
import { SesMail, type SesSettings } from '../infrastructure/ses-mail.js';

export { SesMail };
export { sessionCookies } from '../api/session-cookies.js';
import { BundledPasswordList } from '../infrastructure/bundled-password-list.js';
import { BoundedPasswordHasher } from '../infrastructure/bounded-password-hasher.js';
import { ScryptPasswordHasher } from '../infrastructure/scrypt-password-hasher.js';
import { normalizeEmail } from '../domain/email.js';
import { PostgresAccountStore, PostgresCredentialStore, PostgresInvitationStore, PostgresOneTimeTokenStore, PostgresRoleStore, PostgresSessionStore, PostgresUserStore, emailsOf, personAt } from '../infrastructure/postgres-stores.js';
import { PostgresPrincipalResolver, SessionResolutions, sessionAuthentication, type AuthLogger } from '../infrastructure/session-principals.js';
import { CryptoTokenFactory } from '../infrastructure/token-factory.js';

/**
 * The identity context's only door for the composition root (DEC-M0-5): the principal resolver every other context is given, the middleware that fills it, and the routes.
 *
 * `identityPrincipals` is deliberately a separate call from `register`: the root builds the resolver first, hands it to every context, and only then composes the routes.
 */
export type { AuthLogger } from '../infrastructure/session-principals.js';
export type { BoundedRunner, BreachedPasswords, BreachVerdict, MailMessage, MailPort, PasswordHasher, RateLimiter, RouteLimits } from '../application/ports.js';
export type { IdentityRouteLimits, RefusalLog } from '../api/admission.js';

/**
 * The mail adapter for an environment (M8-04, M8-41), when none is supplied. A test keeps messages. A process with the SES settings sends through SES, in development as in production:
 * the four settings are all-or-nothing and a person has to set each (`loadConfig` refuses the half), so they are an explicit choice and not something a laptop does by accident. Without
 * them, development writes a file a message, and production gets an adapter that fails the send, because a message carries a secret that must not be written to a disk by default and a
 * process that cannot send should say so at the first registration rather than drop the message quietly.
 *
 * SES is not tied to `production`, so a development process with the four settings sends too (DEC-M8-27). `toFiles` is the explicit way to get the files in production, for a rehearsal.
 */
export function defaultMail(environment: {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly directory: string;
  readonly now: () => Date;
  readonly ses?: SesSettings;
  /** Write a file a message without SES, in any environment (`MAIL_TO_FILES`): what a rehearsal of production needs, and what a deployment that serves people leaves off. */
  readonly toFiles?: boolean;
  readonly fetch?: typeof fetch;
}): MailPort {
  if (environment.nodeEnv === 'test') return new MemoryMail();
  if (environment.ses !== undefined) return new SesMail(environment.ses, { fetch: environment.fetch ?? fetch, now: environment.now });
  return environment.nodeEnv === 'development' || environment.toFiles === true ? new DirectoryMail(environment.directory, environment.now) : new UnconfiguredMail();
}

export interface IdentityPrincipalsDeps {
  readonly pool: Pool;
  readonly audit: TransactionalAudit;
  readonly clock: Clock;
  readonly logger?: AuthLogger;
}

export interface IdentityPrincipals {
  /** The port every context takes, answered from the session table. */
  readonly resolver: PrincipalResolver;
  /** To be installed before any controller; it authenticates the request's token and records the answer for `resolver`. */
  readonly middleware: ReturnType<typeof sessionAuthentication>;
}

export function identityPrincipals(deps: IdentityPrincipalsDeps): IdentityPrincipals {
  for (const key of ['pool', 'clock', 'audit'] as const) {
    if (deps[key] === undefined) throw new Error(`identity composition is missing required dependency: ${key}`);
  }
  const resolutions = new SessionResolutions();
  const authenticator = new SessionAuthenticator({ sessions: new PostgresSessionStore(deps.pool), users: new PostgresUserStore(deps.pool, deps.audit), tokens: new CryptoTokenFactory(), clock: deps.clock });
  return { resolver: new PostgresPrincipalResolver(resolutions, deps.logger, deps.clock), middleware: sessionAuthentication(authenticator, resolutions) };
}

export interface IdentityCompositionDeps {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: TransactionalAudit;
  readonly mail: MailPort;
  readonly principals: PrincipalResolver;
  /** The most live sessions a user may hold; the oldest is ended when a login exceeds it. */
  readonly maxSessionsPerUser: number;
  /** Absent in production: scrypt under today's parameters. A test passes a cheaper one. */
  readonly hasher?: PasswordHasher;
  /** Where the authentication routes' counters live (M8-06); the Postgres adapter in production, so the limit is the same across instances. */
  readonly limiter: RateLimiter;
  readonly limits: IdentityRouteLimits;
  /** What takes turns at the derives (M8-08), applied to whatever hasher is in use, so no route escapes it. */
  readonly hashBound: BoundedRunner;
  readonly refusals?: RefusalLog;
  /** The secret an address is hashed under before the audit log keeps it (`AUDIT_ADDRESS_KEY`). */
  readonly auditAddressKey: string;
  /** Where a password is looked up before it is accepted (M8-11). Absent: the list that ships with the code. A test passes one that fails. */
  readonly breached?: BreachedPasswords;
  /** The learner app's origin, for the link in a message (M8-41). Absent: a message carries the code alone. */
  readonly publicUrl?: string;
  /** Studio's origin, for the link in a message asked for from Studio. Absent: such a link opens the learner app. */
  readonly studioUrl?: string;
}

export interface IdentityHandlers {
  readonly register: RegisterHandler;
  readonly login: LoginHandler;
  readonly requestPasswordRecovery: RequestPasswordRecoveryHandler;
  readonly resetPassword: ResetPasswordHandler;
  readonly changePassword: ChangePasswordHandler;
  readonly verifyEmail: VerifyEmailHandler;
  readonly requestEmailVerification: RequestEmailVerificationHandler;
  readonly logout: LogoutHandler;
  readonly logoutAll: LogoutAllHandler;
  readonly sessionStatus: SessionStatusHandler;
  readonly rotateSession: RotateSessionHandler;
  readonly stepUp: StepUpHandler;
  readonly whoAmI: WhoAmIHandler;
  readonly listPeople: ListPeopleHandler;
  readonly listRecentChanges: ListRecentChangesHandler;
  readonly assignRole: AssignRoleHandler;
  readonly removeRole: RemoveRoleHandler;
  readonly assignSubject: AssignSubjectHandler;
  readonly removeSubject: RemoveSubjectHandler;
  readonly blockPerson: BlockPersonHandler;
  readonly unblockPerson: UnblockPersonHandler;
  readonly signOutPerson: SignOutPersonHandler;
  readonly sendPasswordReset: SendPasswordResetHandler;
  readonly deletePerson: DeletePersonHandler;
  readonly deleteOwnAccount: DeleteOwnAccountHandler;
  readonly invitePerson: InvitePersonHandler;
  readonly sendInvitationAgain: SendInvitationAgainHandler;
  readonly showInvitation: ShowInvitationHandler;
  readonly acceptInvitation: AcceptInvitationHandler;
}

/** A send that did not go leaves one warning with the purpose and the correlation id: no address, no body, no code. */
const reportingMailFailures = (log: IdentityCompositionDeps['refusals']): MailFailureReport => ({ purpose, correlationId, reason }) =>
  log?.log({ level: 'warn', message: 'a message was not sent', correlationId, context: 'identity.mail', attributes: { errorCode: 'MAIL_SEND_FAILED', reason: `${purpose}: ${reason}`, route: purpose } });

export function identityHandlers(deps: IdentityCompositionDeps): IdentityHandlers {
  for (const key of ['pool', 'clock', 'identifiers', 'audit', 'mail', 'maxSessionsPerUser', 'limiter', 'limits', 'hashBound', 'auditAddressKey'] as const) {
    if (deps[key] === undefined) throw new Error(`identity composition is missing required dependency: ${key}`);
  }
  if (!Number.isInteger(deps.maxSessionsPerUser) || deps.maxSessionsPerUser < 1) throw new Error('identity composition: maxSessionsPerUser must be a positive integer');
  const users = new PostgresUserStore(deps.pool, deps.audit);
  const sessions = new PostgresSessionStore(deps.pool, deps.audit);
  const oneTime = new PostgresOneTimeTokenStore(deps.pool, deps.audit);
  const credentials = new PostgresCredentialStore(deps.pool, deps.audit);
  const screen = new PasswordScreen({
    source: deps.breached ?? new BundledPasswordList(),
    log: {
      unavailable: ({ action, correlationId, reason }) =>
        deps.refusals?.log({ level: 'warn', message: 'password not checked against known passwords', correlationId, context: 'identity.password', attributes: { errorCode: 'BREACH_CHECK_UNAVAILABLE', reason, route: action } }),
    },
  });
  const common = { users, hasher: new BoundedPasswordHasher(deps.hasher ?? new ScryptPasswordHasher(), deps.hashBound), tokens: new CryptoTokenFactory(), clock: deps.clock, identifiers: deps.identifiers, screen, addressHash: keyedAddressHash(deps.auditAddressKey) };
  const mailFailed = reportingMailFailures(deps.refusals);
  const invitations = new PostgresInvitationStore(deps.pool, deps.audit);
  const sending = { oneTime, tokens: common.tokens, identifiers: deps.identifiers, mail: deps.mail, mailFailed, studioUrl: deps.studioUrl ?? deps.publicUrl };
  const accounts = new PostgresAccountStore(deps.pool, deps.audit);
  const person = { users, clock: deps.clock };
  return {
    blockPerson: new BlockPersonHandler({ ...person, accounts }),
    unblockPerson: new UnblockPersonHandler({ ...person, accounts }),
    signOutPerson: new SignOutPersonHandler({ ...person, credentials }),
    sendPasswordReset: new SendPasswordResetHandler({ ...person, ...sending, credentials, publicUrl: deps.publicUrl, studioUrl: deps.studioUrl, audit: (entry) => deps.audit.recordWithin(deps.pool, entry) }),
    deletePerson: new DeletePersonHandler({ ...person, accounts, addressHash: common.addressHash }),
    deleteOwnAccount: new DeleteOwnAccountHandler({ ...person, accounts, addressHash: common.addressHash, hasher: common.hasher }),
    invitePerson: new InvitePersonHandler({ ...sending, invitations, clock: deps.clock, addressHash: common.addressHash }),
    sendInvitationAgain: new SendInvitationAgainHandler({ ...sending, users, clock: deps.clock }),
    showInvitation: new ShowInvitationHandler({ invitations, tokens: common.tokens, clock: deps.clock }),
    acceptInvitation: new AcceptInvitationHandler({ ...common, invitations }),
    register: new RegisterHandler({ ...common, oneTime, mail: deps.mail, publicUrl: deps.publicUrl, mailFailed }),
    login: new LoginHandler({ ...common, sessions, maxSessionsPerUser: deps.maxSessionsPerUser }),
    requestPasswordRecovery: new RequestPasswordRecoveryHandler({ ...common, oneTime, mail: deps.mail, publicUrl: deps.publicUrl, studioUrl: deps.studioUrl, mailFailed }),
    resetPassword: new ResetPasswordHandler({ ...common, credentials }),
    changePassword: new ChangePasswordHandler({ ...common, sessions, credentials }),
    verifyEmail: new VerifyEmailHandler({ oneTime, users, tokens: common.tokens, clock: deps.clock }),
    requestEmailVerification: new RequestEmailVerificationHandler({ oneTime, users, mail: deps.mail, tokens: common.tokens, clock: deps.clock, identifiers: deps.identifiers, publicUrl: deps.publicUrl }),
    logout: new LogoutHandler({ sessions, tokens: common.tokens, clock: deps.clock }),
    logoutAll: new LogoutAllHandler({ credentials, clock: deps.clock }),
    sessionStatus: new SessionStatusHandler({ sessions, users, tokens: common.tokens, clock: deps.clock }),
    rotateSession: new RotateSessionHandler({ sessions, tokens: common.tokens, clock: deps.clock, identifiers: deps.identifiers }),
    stepUp: new StepUpHandler({ sessions, users, hasher: common.hasher, tokens: common.tokens, clock: deps.clock }),
    whoAmI: new WhoAmIHandler(),
    listPeople: new ListPeopleHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit) }),
    listRecentChanges: new ListRecentChangesHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit) }),
    assignRole: new AssignRoleHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit), clock: deps.clock }),
    removeRole: new RemoveRoleHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit), clock: deps.clock }),
    assignSubject: new AssignSubjectHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit), clock: deps.clock }),
    removeSubject: new RemoveSubjectHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit), clock: deps.clock }),
  };
}

export function register(deps: IdentityCompositionDeps): DynamicModule {
  return IdentityModule.register({ handlers: identityHandlers(deps), principals: deps.principals, admission: new Admission(deps.limiter, deps.limits, deps.refusals) });
}

/** Who the first-administrator command acts as: the system, with an id that is nobody's. */
const BOOTSTRAP_PRINCIPAL = Object.freeze({ kind: 'system' as const, id: '00000000-0000-4000-8000-0000000000b1', roleContext: Object.freeze([ROLES.system]) });

/**
 * Makes the first administrator (M8-12), for an operator with access to the database; `bootstrap-admin.ts` is the command line around it. Nothing in the application's routes calls it.
 * The result says what happened in the words of the handler's refusals, so the command can print them.
 */
/** The person who has an address, for a command the owner runs that records something in their name. */
export async function personByEmail(pool: Pool, email: string): Promise<{ readonly userId: string; readonly roles: readonly string[]; readonly disabled: boolean } | undefined> {
  const normalized = normalizeEmail(email);
  return normalized.ok ? personAt(pool, normalized.value) : undefined;
}

export const staffEmails = (pool: Pool) => (userIds: readonly string[]): Promise<ReadonlyMap<string, string>> => emailsOf(pool, userIds);

export async function bootstrapFirstAdmin(deps: Pick<IdentityCompositionDeps, 'pool' | 'clock' | 'audit'>, email: string, correlationId: string) {
  return new BootstrapFirstAdminHandler({ roles: new PostgresRoleStore(deps.pool, deps.audit), clock: deps.clock }).handle({ email }, { principal: BOOTSTRAP_PRINCIPAL, correlationId });
}

/** The system, as it acts when nobody asked: the same nobody's id the first-administrator command uses, under its own role. */
const HOUSEKEEPING_PRINCIPAL = Object.freeze({ kind: 'system' as const, id: '00000000-0000-4000-8000-0000000000b2', roleContext: Object.freeze([ROLES.system]) });

/** Once an hour: students who have not confirmed their address are told once, and removed two days after that. It is what handles sign-up spam. */
export function unconfirmedAccountsJob(deps: Pick<IdentityCompositionDeps, 'pool' | 'clock' | 'audit' | 'identifiers' | 'auditAddressKey' | 'mail' | 'publicUrl' | 'refusals'>) {
  const accounts = new PostgresAccountStore(deps.pool, deps.audit);
  const handler = new RemoveUnconfirmedAccountsHandler({ accounts, addressHash: keyedAddressHash(deps.auditAddressKey), clock: deps.clock });
  const reminder = new RemindUnconfirmedAccountsHandler({ accounts, clock: deps.clock, oneTime: new PostgresOneTimeTokenStore(deps.pool, deps.audit), tokens: new CryptoTokenFactory(), identifiers: deps.identifiers, mail: deps.mail, mailFailed: reportingMailFailures(deps.refusals), publicUrl: deps.publicUrl });
  return {
    name: 'identity.unconfirmed-accounts.remove',
    everyMs: 3_600_000,
    run: async (): Promise<void> => {
      const context = { principal: HOUSEKEEPING_PRINCIPAL, correlationId: deps.identifiers.next() };
      await reminder.handle({}, context);
      await handler.handle({}, context);
    },
  };
}
