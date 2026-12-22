import { z } from 'zod';

import { getMe } from '@/api/generated/endpoints/me/me';
import type { MemberRead } from '@/api/generated/model';
import { GetMeResponse } from '@/api/generated/zod/me/me.zod';

import type { CachedMember } from './member-cache';
import { memberStatusSchema } from './status';

/** The part of `GET /me` that decides where the member goes. */
const meSchema = GetMeResponse.pick({ id: true, needs_onboarding: true, consents: true }).extend({
  /** An erased account has no session, so `purged` never comes with an answer. */
  status: memberStatusSchema.exclude(['needs_onboarding']),
  /** The API does not send it yet. */
  is_test: z.boolean().optional(),
});

export interface SessionMember extends CachedMember {
  analyticsAllowed: boolean;
}

export interface FetchedMember {
  member: SessionMember;
  /** The whole answer, for the screens. It has personal data: memory only. */
  profile: MemberRead;
}

export async function fetchMember(): Promise<FetchedMember> {
  const profile = await getMe();
  const me = meSchema.parse(profile);
  const consented = me.consents.some(({ kind, active }) => kind === 'analytics' && active);
  return {
    profile,
    member: {
      status: me.needs_onboarding && me.status === 'pending' ? 'needs_onboarding' : me.status,
      memberId: me.id,
      // Test members are never measured (CS-003 plan section 10.1). While the API does not say
      // who is one, nobody is measured.
      analyticsAllowed: consented && me.is_test === false,
    },
  };
}
