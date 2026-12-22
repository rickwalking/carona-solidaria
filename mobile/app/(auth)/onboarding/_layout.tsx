import { Stack } from 'expo-router';
import { useEffect } from 'react';

import { clearDraft } from '@/features/auth';

/** Leaving onboarding, by finishing it or by signing out, forgets what was typed. */
export default function OnboardingLayout() {
  useEffect(() => clearDraft, []);
  return <Stack screenOptions={{ headerShown: false }} />;
}
