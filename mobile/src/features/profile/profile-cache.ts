import { getGetMeQueryKey } from '@/api/generated/endpoints/me/me';
import type { MemberRead } from '@/api/generated/model';
import { queryClient } from '@/lib/query/client';
import { useSessionStore } from '@/lib/session/store';

export const currentMember = () => useSessionStore.getState().memberId;

/**
 * Shows a change that the API confirmed. Not when `memberId` has left meanwhile: the data must
 * not reach the next person on this phone.
 */
export function updateProfile(
  memberId: string | null,
  change: (profile: MemberRead) => MemberRead,
): void {
  if (memberId === null || currentMember() !== memberId) return;
  queryClient.setQueryData<MemberRead>(getGetMeQueryKey(), (old) => old && change(old));
}
