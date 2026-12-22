import { z } from 'zod';

import { apiFetch, ME_PATH } from '@/api/client';

import type { CachedMember } from './member-cache';
import { memberStatusSchema } from './status';

/** The part of `GET /me` the session needs. CS-015 replaces this with the generated client. */
const meSchema = z.object({
  id: z.string().min(1),
  status: memberStatusSchema.exclude(['needs_onboarding']),
  needs_onboarding: z.boolean().default(false),
  consents: z.array(z.object({ kind: z.string(), active: z.boolean() })).default([]),
  /** The API does not send it yet. */
  is_test: z.boolean().optional(),
});

export interface SessionMember extends CachedMember {
  analyticsAllowed: boolean;
}

export async function fetchMember(): Promise<SessionMember> {
  const me = meSchema.parse(await apiFetch<unknown>(ME_PATH));
  const consented = me.consents.some(({ kind, active }) => kind === 'analytics' && active);
  return {
    status: me.needs_onboarding && me.status === 'pending' ? 'needs_onboarding' : me.status,
    memberId: me.id,
    // Test members are never measured (CS-003 plan section 10.1). While the API does not say
    // who is one, nobody is measured.
    analyticsAllowed: consented && me.is_test === false,
  };
}
