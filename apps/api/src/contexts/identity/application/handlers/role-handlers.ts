import { ROLES } from '../../../../platform/auth/roles.js';
import { normalizeEmail } from '../../domain/email.js';
import { isSubject } from '../../domain/subjects.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, policy, type ApplicationError } from '../authorization.js';
import type { AccountChange, ApplicationContext, Clock, PersonRow, RoleOperation, RoleStore } from '../ports.js';

/**
 * Giving a person a role, and taking it away (M8-12, closes D96 in docs/DEBT.md), and making the first administrator.
 *
 * **Who.** `admin`, alone. The policy names no other role, and the spec holds it to that.
 *
 * **What.** The roles a person can hold: the human ones. `guest` is what nobody has logged in is, and `system` and `generation_pipeline` are machines; none of them is assigned to a
 * person, so the command refuses them as it refuses a word that is not a role. Taking a person's last role is refused (the table requires one), and so is taking the last enabled
 * `admin`: the one change that leaves nobody able to make another. An administrator may add to their own roles, with the password typed again, and takes nothing
 * from them (DEC-M8-59): they keep their Administrator role until another administrator removes it.
 *
 * **When it takes effect.** At the person's next request. A session does not carry the roles it was made with; `SessionAuthenticator` reads the user on every request, so a revoked
 * `admin` acts as one for no longer than the request in flight when it was revoked (DEC-M8-5 in docs/IMPLEMENTATION-DECISIONS.md).
 *
 * **What it tells the caller.** Whether the address is registered: an administrator who names an unknown address is told so. That is the opposite of DEC-M8-2, which is about a
 * stranger, and the caller here has been authenticated and holds the role that may ask.
 *
 * Every change that changes something is audited, naming the person and the role; one that changes nothing (a role already held) is not. The row is written by the store in the transaction
 * that changes the roles (M8-14): a grant with no record of who made it cannot be left by a crash or a failed write between the two.
 */
export const ASSIGN_ROLE_POLICY = policy('AssignRole', [ROLES.admin], true);
export const REMOVE_ROLE_POLICY = policy('RemoveRole', [ROLES.admin], true);
export const ASSIGN_SUBJECT_POLICY = policy('AssignSubject', [ROLES.admin], true);
export const REMOVE_SUBJECT_POLICY = policy('RemoveSubject', [ROLES.admin], true);
export const LIST_PEOPLE_POLICY = policy('ListPeople', [ROLES.admin]);
export const LIST_RECENT_CHANGES_POLICY = policy('ListRecentChanges', [ROLES.admin]);
export const BOOTSTRAP_ADMIN_POLICY = policy('BootstrapFirstAdmin', [ROLES.system]);

/** The roles a person can hold. */
export const ASSIGNABLE_ROLES: readonly string[] = Object.freeze([ROLES.learner, ROLES.author, ROLES.reviewer, ROLES.contentOps, ROLES.curriculumCurator, ROLES.examOwner, ROLES.ops, ROLES.admin]);

const isAssignable = (value: unknown): value is string => typeof value === 'string' && ASSIGNABLE_ROLES.includes(value);

interface Deps {
  readonly roles: RoleStore;
  readonly clock: Clock;
}

export interface RoleChanged {
  readonly userId: string;
  readonly roles: readonly string[];
  readonly changed: boolean;
}

async function change(deps: Deps, operation: RoleOperation, command: { readonly email: unknown; readonly role: unknown }, context: ApplicationContext, declared: typeof ASSIGN_ROLE_POLICY): Promise<Result<RoleChanged, ApplicationError>> {
  const permitted = authorize(declared, context);
  if (!permitted.ok) return err(permitted.error);
  const email = normalizeEmail(command.email);
  if (!email.ok) return err(applicationError('Validation', email.error, 'That is not an email address.'));
  if (!isAssignable(command.role)) return err(applicationError('Validation', 'ROLE_NOT_ASSIGNABLE', 'That is not a role a person can hold.'));

  const now = deps.clock.now();
  const outcome = await deps.roles.change({
    actorId: context.principal.id,
    email: email.value,
    role: command.role,
    operation,
    // written by the store in the transaction that changes the roles, and only if they change
    audit: (userId) => ({
      principal: context.principal,
      action: operation === 'assign' ? 'RoleAssigned' : 'RoleRemoved',
      targetContext: 'identity',
      targetType: 'UserRole',
      targetId: `${userId}:${command.role}`,
      correlationId: context.correlationId,
      occurredAt: now,
    }),
  });
  switch (outcome.status) {
    case 'not_found':
      return err(applicationError('NotFound', 'USER_NOT_FOUND', 'There is no one with that address.'));
    case 'self':
      return err(applicationError('RuleViolation', 'OWN_ROLES', 'Another administrator takes a role or a subject from your own account.'));
    case 'last_role':
      return err(applicationError('RuleViolation', 'LAST_ROLE', 'A person must keep at least one role.'));
    case 'last_admin':
      return err(applicationError('RuleViolation', 'LAST_ADMIN', 'The last administrator cannot be removed.'));
    case 'unchanged':
      return ok({ userId: outcome.userId, roles: outcome.roles, changed: false });
    case 'changed':
      return ok({ userId: outcome.userId, roles: outcome.roles, changed: true });
  }
}

export class AssignRoleHandler {
  readonly name = 'AssignRole';
  readonly policy = ASSIGN_ROLE_POLICY;

  constructor(private readonly deps: Deps) {}

  handle(command: { readonly email: unknown; readonly role: unknown }, context: ApplicationContext): Promise<Result<RoleChanged, ApplicationError>> {
    return change(this.deps, 'assign', command, context, this.policy);
  }
}

export class RemoveRoleHandler {
  readonly name = 'RemoveRole';
  readonly policy = REMOVE_ROLE_POLICY;

  constructor(private readonly deps: Deps) {}

  handle(command: { readonly email: unknown; readonly role: unknown }, context: ApplicationContext): Promise<Result<RoleChanged, ApplicationError>> {
    return change(this.deps, 'remove', command, context, this.policy);
  }
}

export interface SubjectChanged {
  readonly userId: string;
  readonly subjects: readonly string[];
  readonly changed: boolean;
}

/**
 * Giving a person a subject to write or review in, and taking it away. A subject is not a role: it grants nothing and narrows `author` and `reviewer` to the papers they may
 * touch, so a person with a subject and no role can do nothing with it. It is chosen from a closed list, needs the password typed again, is audited like a role, and is added to one's
 * own account, and not taken from it, as a role is. It reaches the content policies at the person's next request, as a `subject:` entry beside their roles.
 */
async function changeSubject(deps: Deps, operation: RoleOperation, command: { readonly email: unknown; readonly subject: unknown }, context: ApplicationContext, declared: typeof ASSIGN_SUBJECT_POLICY): Promise<Result<SubjectChanged, ApplicationError>> {
  const permitted = authorize(declared, context);
  if (!permitted.ok) return err(permitted.error);
  const email = normalizeEmail(command.email);
  if (!email.ok) return err(applicationError('Validation', email.error, 'That is not an email address.'));
  if (!isSubject(command.subject)) return err(applicationError('Validation', 'SUBJECT_NOT_KNOWN', 'That is not a subject we have questions in.'));
  const subject = command.subject;

  const now = deps.clock.now();
  const outcome = await deps.roles.changeSubject({
    actorId: context.principal.id,
    email: email.value,
    subject,
    operation,
    audit: (userId) => ({
      principal: context.principal,
      action: operation === 'assign' ? 'SubjectAssigned' : 'SubjectRemoved',
      targetContext: 'identity',
      targetType: 'UserSubject',
      targetId: `${userId}:${subject}`,
      correlationId: context.correlationId,
      occurredAt: now,
    }),
  });
  switch (outcome.status) {
    case 'not_found':
      return err(applicationError('NotFound', 'USER_NOT_FOUND', 'There is no one with that address.'));
    case 'self':
      return err(applicationError('RuleViolation', 'OWN_ROLES', 'Another administrator takes a role or a subject from your own account.'));
    case 'unchanged':
      return ok({ userId: outcome.userId, subjects: outcome.subjects, changed: false });
    case 'changed':
      return ok({ userId: outcome.userId, subjects: outcome.subjects, changed: true });
  }
}

export class AssignSubjectHandler {
  readonly name = 'AssignSubject';
  readonly policy = ASSIGN_SUBJECT_POLICY;

  constructor(private readonly deps: Deps) {}

  handle(command: { readonly email: unknown; readonly subject: unknown }, context: ApplicationContext): Promise<Result<SubjectChanged, ApplicationError>> {
    return changeSubject(this.deps, 'assign', command, context, this.policy);
  }
}

export class RemoveSubjectHandler {
  readonly name = 'RemoveSubject';
  readonly policy = REMOVE_SUBJECT_POLICY;

  constructor(private readonly deps: Deps) {}

  handle(command: { readonly email: unknown; readonly subject: unknown }, context: ApplicationContext): Promise<Result<SubjectChanged, ApplicationError>> {
    return changeSubject(this.deps, 'remove', command, context, this.policy);
  }
}

/**
 * The first administrator. By definition nobody can make one, so this is not a route: it is a command an operator runs with access to the database (`bootstrap-admin.ts`), acting as
 * `system`, and it does exactly one thing. It makes a registered person with a verified address an `admin` if no enabled admin exists, and refuses otherwise, so running it again
 * later, or running it by mistake on a live system, changes nothing. Nothing reaches it over HTTP.
 */
export class BootstrapFirstAdminHandler {
  readonly name = 'BootstrapFirstAdmin';
  readonly policy = BOOTSTRAP_ADMIN_POLICY;

  constructor(private readonly deps: Deps) {}

  async handle(command: { readonly email: unknown }, context: ApplicationContext): Promise<Result<{ readonly userId: string }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const email = normalizeEmail(command.email);
    if (!email.ok) return err(applicationError('Validation', email.error, 'That is not an email address.'));
    const now = this.deps.clock.now();
    const outcome = await this.deps.roles.grantFirstAdmin(email.value, (userId) => ({
      principal: context.principal,
      action: 'FirstAdminGranted',
      targetContext: 'identity',
      targetType: 'UserRole',
      targetId: `${userId}:${ROLES.admin}`,
      correlationId: context.correlationId,
      occurredAt: now,
    }));
    switch (outcome.status) {
      case 'not_found':
        return err(applicationError('NotFound', 'USER_NOT_FOUND', 'There is no one with that address; register it first.'));
      case 'not_verified':
        return err(applicationError('RuleViolation', 'EMAIL_NOT_VERIFIED', 'That address is not verified yet.'));
      case 'admin_exists':
        return err(applicationError('RuleViolation', 'ADMIN_EXISTS', 'There is already an administrator; roles are assigned by one.'));
      case 'granted':
        return ok({ userId: outcome.userId });
    }
  }
}

/** The page of people an administrator keeps: everyone with an account, by address, and the roles each holds. A read, so it asks for no password again. */
export class ListPeopleHandler {
  readonly name = 'ListPeople';
  readonly policy = LIST_PEOPLE_POLICY;

  constructor(private readonly deps: { readonly roles: RoleStore }) {}

  async handle(_command: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly people: readonly PersonRow[] }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    return ok({ people: await this.deps.roles.list() });
  }
}

/** How many changes the page of people shows. */
const RECENT_CHANGES = 30;

export class ListRecentChangesHandler {
  readonly name = 'ListRecentChanges';
  readonly policy = LIST_RECENT_CHANGES_POLICY;

  constructor(private readonly deps: { readonly roles: RoleStore }) {}

  async handle(_command: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly changes: readonly AccountChange[] }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    return ok({ changes: await this.deps.roles.recentChanges(RECENT_CHANGES) });
  }
}
