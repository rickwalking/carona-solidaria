import { useSessionStore } from '@/lib/session/store';
import { tileOfMember } from '@/ui';

/** My own tile number. Null in a mocked session, which has no member. */
export function useYou(): number | null {
  const memberId = useSessionStore((state) => state.memberId);
  return memberId === null ? null : tileOfMember(memberId);
}
