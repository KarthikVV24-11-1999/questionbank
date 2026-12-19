import { z } from 'zod';
import { AuthoringItemSchema, AuthoringItemVersionSchema, AuthoringReviewerCommentSchema } from '@questionbank/contracts/content-schemas';

/**
 * What the server sends of a question, read for what this page uses and no more. The contract's own schema for a question's version names the author as `authoredById`, and the
 * server sends `authoredBy` (an object); the contract's schemas refuse anything they do not list, so reading the server's answer with them failed for every question it made, after the
 * question had been kept. Reading only the fields used, and letting the rest be, is what keeps a page working when the server adds one.
 */
const Version = AuthoringItemVersionSchema.omit({ authoredById: true, createdAt: true }).loose();
export const ServerItemSchema = AuthoringItemSchema.omit({ versions: true }).extend({ versions: z.array(Version) }).loose();
export type ServerItem = z.infer<typeof ServerItemSchema>;

export const ServerQuestionSchema = z.object({ question: ServerItemSchema, latestComment: AuthoringReviewerCommentSchema.loose().optional() }).loose();
export type ServerQuestion = z.infer<typeof ServerQuestionSchema>;
export const ServerQuestionsSchema = z.object({ questions: z.array(ServerQuestionSchema) }).loose();
