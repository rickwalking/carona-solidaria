import { z } from 'zod';

/** What the API can say about a signed-in member (CS-003 plan section 5). */
export const memberStatusSchema = z.enum([
  'needs_onboarding',
  'pending',
  'rejected',
  'suspended',
  'deletion_requested',
  'approved',
]);

export type MemberStatus = z.infer<typeof memberStatusSchema>;

/** `booting` until the first decision, then where the session gate sends the user. */
export type SessionStatus = 'booting' | 'anonymous' | MemberStatus;
