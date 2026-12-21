import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColorValue } from 'react-native';

type IconName = ComponentProps<typeof MaterialIcons>['name'];

type IconColor = Exclude<ComponentProps<typeof MaterialIcons>['color'], undefined>;

interface TabIconProps {
  color: ColorValue | null;
  size: number;
}

const icon = (name: IconName) =>
  function TabIcon({ color, size }: TabIconProps) {
    return <MaterialIcons name={name} size={size} color={color as IconColor} />;
  };

const icons = {
  events: icon('event'),
  rides: icon('directions-car'),
  inbox: icon('notifications'),
  profile: icon('person'),
};

export default function TabsLayout() {
  const { t } = useTranslation(['events', 'rides', 'inbox', 'profile']);
  return (
    <Tabs screenOptions={{ headerShown: false }}>
      <Tabs.Screen
        name="events/index"
        options={{ title: t('events:tab'), tabBarIcon: icons.events }}
      />
      <Tabs.Screen
        name="my-rides/index"
        options={{ title: t('rides:tab'), tabBarIcon: icons.rides }}
      />
      <Tabs.Screen
        name="inbox/index"
        options={{ title: t('inbox:tab'), tabBarIcon: icons.inbox }}
      />
      <Tabs.Screen
        name="profile/index"
        options={{ title: t('profile:tab'), tabBarIcon: icons.profile }}
      />
    </Tabs>
  );
}
