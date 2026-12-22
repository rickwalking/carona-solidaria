import { Tabs } from 'expo-router';

import { MainTabBar } from '@/features/boot';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <MainTabBar {...props} />}>
      <Tabs.Screen name="events/index" />
      <Tabs.Screen name="my-rides/index" />
      <Tabs.Screen name="inbox/index" />
      <Tabs.Screen name="profile/index" />
    </Tabs>
  );
}
