import { z } from 'zod';

/**
 * What the Studio asks of Identity: who the signed-in person is, the people an administrator keeps, and the answers to the two calls that change
 * something. The Studio signs in through the routes the learner app signs in through, with the same cookie session; these are only the shapes of what comes back.
 */
export const MeSchema = z.object({ userId: z.string(), roles: z.array(z.string()), subjects: z.array(z.string()).optional() });
export type Me = z.infer<typeof MeSchema>;

export const PersonSchema = z.object({ userId: z.string(), email: z.string(), roles: z.array(z.string()), subjects: z.array(z.string()).optional(), disabled: z.boolean(), invited: z.boolean(), confirmed: z.boolean(), invitationExpiresAt: z.string().nullable().optional(), lastSignedInAt: z.string().nullable() });
export type Person = z.infer<typeof PersonSchema>;
export const PeopleSchema = z.object({ people: z.array(PersonSchema) });

export const AccountChangeSchema = z.object({ at: z.string(), action: z.string(), value: z.string().nullable(), by: z.string().nullable(), bySystem: z.boolean(), person: z.string().nullable() });
export type AccountChange = z.infer<typeof AccountChangeSchema>;
export const ChangesSchema = z.object({ changes: z.array(AccountChangeSchema) });

/** An invitation: whether its message went. */
export const InvitedSchema = z.object({ sent: z.boolean() });
/** A change to a whole account, made. */
export const DoneSchema = z.object({ done: z.boolean() });
/** Whose invitation was taken up, so that the page can sign them in. */
export const AcceptedSchema = z.object({ email: z.string() });

/** A call whose answer is read for nothing but that it came. */
export const AnsweredSchema = z.object({}).passthrough();

/** The roles that open the Studio: every role a person can hold but `learner`, which is the one everyone has. */
export const STAFF_ROLES = ['author', 'reviewer', 'content_ops', 'curriculum_curator', 'exam_owner', 'ops', 'admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
