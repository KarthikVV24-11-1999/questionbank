import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, Inject, Ip, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ROLES } from '../../../platform/auth/roles.js';
import type { ApplicationError } from '../application/authorization.js';
import type { ApplicationContext } from '../application/ports.js';
import { isSaturation } from '../application/saturation.js';
import type { IdentityHandlers } from '../public/composition.js';
import type { Admission, RouteClass } from './admission.js';
import { statusForKind, toProblemDetails } from './problem-details.js';
import { clearSessionCookies, setSessionCookies } from './session-cookies.js';

export const IDENTITY_HANDLERS = Symbol('IDENTITY_HANDLERS');
export const IDENTITY_PRINCIPAL_RESOLVER = Symbol('IDENTITY_PRINCIPAL_RESOLVER');
export const IDENTITY_ADMISSION = Symbol('IDENTITY_ADMISSION');

/** What a route is limited by (M8-07). `null` on a route is a statement that it costs nothing worth limiting: a session ends, or is swapped for another. */
interface Limit {
  readonly route: RouteClass;
  readonly action: string;
  /** The text the caller named, or the signed-in user, or nobody. */
  readonly subject: { readonly text: unknown } | 'principal' | null;
}

/** How long a caller is told to wait when the work is saturated: long enough for a queue to drain a little, short enough not to be a lockout. */
const BUSY_RETRY_SECONDS = 5;

export interface PrincipalResolver {
  resolve(headers: Record<string, string | string[] | undefined>): ApplicationContext['principal'] | null;
  /** Whether the person typed their password again in the last ten minutes, from the session and nothing the caller sent (ADR-0067). */
  stepUpSatisfied?(headers: Record<string, string | string[] | undefined>): boolean;
}

interface Routed {
  readonly name: string;
  handle(input: never, context: ApplicationContext): Promise<{ ok: true; value: unknown } | { ok: false; error: ApplicationError }>;
}

/** Who a request is before it has logged in: nobody, with the one role the public routes admit. */
const ANONYMOUS = Object.freeze({ kind: 'human' as const, id: '00000000-0000-4000-8000-000000000000', roleContext: Object.freeze([ROLES.guest]) });

const BEARER = 'Bearer ';

/**
 * HTTP for identity (M8-01 to M8-04): registering, logging in, sessions, verification and recovery.
 *
 * Two kinds of route. The public ones (register, login, recovery, reset, verify) act as nobody; the others act as the principal the session middleware resolved for the
 * request, through the same `PrincipalResolver` port every other context takes. A route that needs the session's own token (logout, rotate, change of password) reads it from
 * the header it came in on: the principal says who, and does not say which of their sessions.
 *
 * Nothing here says whether an address is registered. Every public route answers the same for a known and an unknown one, and a refusal carries the same body whatever refused.
 */
@Controller()
export class IdentityController {
  constructor(
    @Inject(IDENTITY_HANDLERS) private readonly handlers: IdentityHandlers,
    @Inject(IDENTITY_PRINCIPAL_RESOLVER) private readonly principals: PrincipalResolver,
    @Inject(IDENTITY_ADMISSION) private readonly admission: Admission,
  ) {}

  @Post('/v1/identity/register')
  async register(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.register, { email: field(body, 'email'), password: field(body, 'password') }, 202, 'anonymous', { route: 'register', action: 'register', subject: { text: field(body, 'email') } }, ip);
  }

  @Post('/v1/identity/login')
  async login(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.login, { email: field(body, 'email'), password: field(body, 'password') }, 200, 'anonymous', { route: 'login', action: 'login', subject: { text: field(body, 'email') } }, ip);
  }

  @Post('/v1/identity/password/recovery')
  async requestRecovery(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.requestPasswordRecovery, { email: field(body, 'email'), from: field(body, 'from') }, 202, 'anonymous', { route: 'recovery', action: 'recovery', subject: { text: field(body, 'email') } }, ip);
  }

  @Post('/v1/identity/password/reset')
  async resetPassword(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.resetPassword, { token: field(body, 'token'), newPassword: field(body, 'newPassword') }, 200, 'anonymous', { route: 'reset', action: 'reset', subject: null }, ip);
  }

  @Post('/v1/identity/email/verify')
  async verifyEmail(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.verifyEmail, { token: field(body, 'token') }, 200, 'anonymous', { route: 'verification', action: 'verify-submit', subject: null }, ip);
  }

  @Post('/v1/identity/logout')
  async logout(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.logout, { sessionToken: bearerOf(headers) }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/logout-all')
  async logoutAll(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.logoutAll, {}, 200, 'session', null, ip);
  }

  /** Whether the session the request carries is in force, and whether a later sign-in ended it (D122). A read, so it asks for no echo, and it answers 200 either way. */
  @Get('/v1/identity/session')
  async sessionStatus(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.sessionStatus, { sessionToken: bearerOf(headers) }, 200, 'anonymous', null, ip);
  }

  @Post('/v1/identity/session/rotate')
  async rotate(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.rotateSession, { sessionToken: bearerOf(headers) }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/password/change')
  async changePassword(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.changePassword, { sessionToken: bearerOf(headers), currentPassword: field(body, 'currentPassword'), newPassword: field(body, 'newPassword') }, 200, 'session', { route: 'passwordChange', action: 'password-change', subject: 'principal' }, ip);
  }

  @Post('/v1/identity/email/verification')
  async requestVerification(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.requestEmailVerification, {}, 202, 'session', { route: 'verification', action: 'verify-issue', subject: 'principal' }, ip);
  }

  /** Admin only, and it derives nothing, so no limit of its own (M8-12): the cost of a call is two row locks and an update. */
  /** Who the signed-in person is: their own id and roles. The page a staff member opens on reads this to decide what to show. */
  @Get('/v1/identity/me')
  async me(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.whoAmI, {}, 200, 'session', null, ip);
  }

  /** The person types their password again; for ten minutes after, the publication, approval and role-change routes allow them (ADR-0067). Limited like a sign-in: each try costs a derive. */
  @Post('/v1/identity/step-up')
  async stepUp(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.stepUp, { sessionToken: bearerOf(headers), password: field(body, 'password') }, 200, 'session', { route: 'passwordChange', action: 'step-up', subject: 'principal' }, ip);
  }

  /** Admin only: everyone with an account, and the roles each holds. */
  @Get('/v1/identity/people')
  async people(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.listPeople, {}, 200, 'session', null, ip);
  }

  /** Admin only, with the password typed again: an account for a member of staff, who is sent a link to choose a password. */
  @Post('/v1/identity/invitations')
  async invite(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.invitePerson, { email: field(body, 'email'), roles: field(body, 'roles'), subjects: field(body, 'subjects') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/invitations/again')
  async inviteAgain(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.sendInvitationAgain, { userId: field(body, 'userId') }, 200, 'session', null, ip);
  }

  /** The invited person, who has no session yet: the code in their message is what says who they are. */
  @Post('/v1/identity/invitations/accept')
  async acceptInvitation(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.acceptInvitation, { token: field(body, 'token'), newPassword: field(body, 'newPassword') }, 200, 'anonymous', { route: 'reset', action: 'reset', subject: null }, ip);
  }

  /** Which account a link is for. It is limited as accepting one is. */
  @Post('/v1/identity/invitations/show')
  async showInvitation(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.showInvitation, { token: field(body, 'token') }, 200, 'anonymous', { route: 'reset', action: 'invitation-show', subject: null }, ip);
  }

  /** Admin only: who gave or removed what, and when. */
  @Get('/v1/identity/people/changes')
  async recentChanges(@Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.listRecentChanges, {}, 200, 'session', null, ip);
  }

  /** Admin only, each with the password typed again: what is done to a whole account. */
  @Post('/v1/identity/people/block')
  async block(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.blockPerson, { userId: field(body, 'userId') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/people/unblock')
  async unblock(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.unblockPerson, { userId: field(body, 'userId') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/people/sign-out')
  async signOutPerson(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.signOutPerson, { userId: field(body, 'userId') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/people/password-reset')
  async sendPasswordReset(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.sendPasswordReset, { userId: field(body, 'userId') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/people/delete')
  async deletePerson(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.deletePerson, { userId: field(body, 'userId'), email: field(body, 'email') }, 200, 'session', null, ip);
  }

  /** A student deletes their own account, with their password. Limited like a password change: each try costs a derive. */
  @Post('/v1/identity/account/delete')
  async deleteOwnAccount(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.deleteOwnAccount, { password: field(body, 'password') }, 200, 'session', { route: 'passwordChange', action: 'account-delete', subject: 'principal' }, ip);
  }

  @Post('/v1/identity/roles/assign')
  async assignRole(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.assignRole, { email: field(body, 'email'), role: field(body, 'role') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/roles/remove')
  async removeRole(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.removeRole, { email: field(body, 'email'), role: field(body, 'role') }, 200, 'session', null, ip);
  }

  /** Admin only, with the password typed again: the subject a person writes or reviews in. */
  @Post('/v1/identity/subjects/assign')
  async assignSubject(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.assignSubject, { email: field(body, 'email'), subject: field(body, 'subject') }, 200, 'session', null, ip);
  }

  @Post('/v1/identity/subjects/remove')
  async removeSubject(@Body() body: unknown, @Headers() headers: Record<string, string>, @Ip() ip: string, @Res() response: Response): Promise<void> {
    await this.run(response, headers, this.handlers.removeSubject, { email: field(body, 'email'), subject: field(body, 'subject') }, 200, 'session', null, ip);
  }

  private async run<I>(response: Response, headers: Record<string, string>, handler: Routed, input: I, success: number, as: 'anonymous' | 'session', limit: Limit | null, ip: string): Promise<void> {
    const correlationId = headers['x-correlation-id'] ?? randomUUID();
    response.setHeader('X-Correlation-Id', correlationId);
    // A session token, a verification code: nothing here is for a cache to keep.
    response.setHeader('Cache-Control', 'no-store');

    const principal = as === 'anonymous' ? ANONYMOUS : this.principals.resolve(headers);
    if (principal === null) {
      this.fail(response, { kind: 'Authentication', code: 'Authentication', message: 'Authentication is required.' }, correlationId);
      return;
    }
    if (limit !== null) {
      // Before the handler, so that a limited request costs a counter and nothing else: no lookup of the address, no derive.
      const subject = limit.subject === null ? null : limit.subject === 'principal' ? principal.id : typeof limit.subject.text === 'string' ? limit.subject.text : '';
      const admitted = await this.admission.check({ route: limit.route, action: limit.action, ip, subject }, correlationId);
      if (!admitted.allowed) {
        if (admitted.kind === 'limited') {
          response.setHeader('Retry-After', String(admitted.retryAfterSeconds));
          this.fail(response, { kind: 'RateLimited', code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' }, correlationId);
        } else {
          this.fail(response, { kind: 'Unavailable', code: 'UNAVAILABLE', message: 'The service is unavailable. Try again shortly.' }, correlationId);
        }
        return;
      }
    }
    let result: Awaited<ReturnType<Routed['handle']>>;
    try {
      result = await handler.handle(input as never, { principal, correlationId, stepUpSatisfied: as === 'session' && this.principals.stepUpSatisfied?.(headers) === true });
    } catch (error) {
      if (!isSaturation(error)) throw error;
      // The same answer for every caller whatever they asked about: a full queue is not a reason to tell an address from another.
      this.admission.record('WORK_SATURATED', error.reason, limit?.action ?? handler.name, correlationId);
      response.setHeader('Retry-After', String(BUSY_RETRY_SECONDS));
      this.fail(response, { kind: 'Unavailable', code: 'BUSY', message: 'The service is busy. Try again shortly.' }, correlationId);
      return;
    }
    if (!result.ok) {
      this.fail(response, result.error, correlationId);
      return;
    }
    // a browser's session lives in a cookie it cannot read from script (ADR-0065); the token is still in the body for a client that is not a browser
    if (handler.name === 'Login' || handler.name === 'RotateSession') {
      const issued = result.value as { readonly sessionToken: string; readonly expiresAt: string };
      setSessionCookies(response, issued.sessionToken, issued.expiresAt);
    } else if (handler.name === 'Logout' || handler.name === 'LogoutAll' || handler.name === 'DeleteOwnAccount') {
      clearSessionCookies(response);
    }
    response.status(success).json(result.value);
  }

  private fail(response: Response, error: ApplicationError, correlationId: string): void {
    response.status(statusForKind(error.kind)).type('application/problem+json').json(toProblemDetails(error, correlationId));
  }
}

function field(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>)[name] : undefined;
}

function bearerOf(headers: Record<string, string>): string | undefined {
  const raw = headers['authorization'];
  return typeof raw === 'string' && raw.startsWith(BEARER) ? raw.slice(BEARER.length) : undefined;
}
