import { Redirect, Stack } from 'expo-router';

import { useSessionGate } from '@/lib/session/gate';

export default function PendingLayout() {
  const { ready, redirect } = useSessionGate();
  if (!ready) return null;
  if (redirect !== null) return <Redirect href={redirect} />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
