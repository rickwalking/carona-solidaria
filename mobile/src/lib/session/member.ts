import { z } from 'zod';

import { apiFetch, ME_PATH } from '@/api/client';

import { memberStatusSchema, type MemberStatus } from './status';

/**
 * The part of `GET /me` the gate needs (CS-000 plan section 6). The endpoint arrives with
 * CS-004; CS-015 replaces this with the generated client.
 */
const meSchema = z.object({
  status: memberStatusSchema.exclude(['needs_onboarding']),
  needs_onboarding: z.boolean().default(false),
});

export async function fetchMemberStatus(): Promise<MemberStatus> {
  const me = meSchema.parse(await apiFetch<unknown>(ME_PATH));
  return me.needs_onboarding && me.status === 'pending' ? 'needs_onboarding' : me.status;
}
