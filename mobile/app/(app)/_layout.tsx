import { Redirect, Stack } from 'expo-router';

import { LandingMessages } from '@/features/landing';
import { MemberNotifications } from '@/features/notifications';
import { MemberCache } from '@/lib/query/member-cache';
import { useSessionGate } from '@/lib/session/gate';

export default function AppLayout() {
  const { ready, redirect } = useSessionGate();
  if (!ready) return null;
  if (redirect !== null) return <Redirect href={redirect} />;
  return (
    <MemberCache>
      <LandingMessages>
        <Stack screenOptions={{ headerShown: false }} />
      </LandingMessages>
      <MemberNotifications />
    </MemberCache>
  );
}
