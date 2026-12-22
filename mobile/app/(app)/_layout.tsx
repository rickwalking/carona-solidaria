import { Redirect, Stack } from 'expo-router';

import { MemberNotifications } from '@/features/notifications';
import { MemberCache } from '@/lib/query/member-cache';
import { useSessionGate } from '@/lib/session/gate';

export default function AppLayout() {
  const { ready, redirect } = useSessionGate();
  if (!ready) return null;
  if (redirect !== null) return <Redirect href={redirect} />;
  return (
    <MemberCache>
      <Stack screenOptions={{ headerShown: false }} />
      <MemberNotifications />
    </MemberCache>
  );
}
