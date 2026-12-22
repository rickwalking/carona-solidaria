import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AccountRestoredMessage } from '@/features/auth';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { EmptyState, EventRow, Heading, Screen } from '@/ui';

import { figureOf, groupByWeek, involvementIn } from './event';
import { DataMessage, NothingYet, usePullToRefresh } from './load-state';
import { useEvents, usePastRides, useRideSummaries } from './queries';
import { useNow } from './use-now';

interface EventsScreenProps {
  /** The parts of the header about "Sua próxima carona". Null when there is none. */
  nextRide?: {
    figure: (size: number) => ReactNode;
    figureSize: number;
    children: ReactNode;
    below: ReactNode;
  } | null;
}

/** S-30 */
export function EventsScreen({ nextRide }: EventsScreenProps) {
  const { t } = useTranslation('events');
  const events = useEvents();
  const rides = useRideSummaries();
  // The next ride can be a way back from an event that has ended.
  const past = usePastRides();
  const refreshControl = usePullToRefresh([events, rides, past]);
  return (
    <Screen
      title={t('title')}
      refreshControl={refreshControl}
      message={
        <>
          <AccountRestoredMessage />
          {events.data && <DataMessage events={events} rides={rides} past={past} />}
        </>
      }
      content={events.data ? <EventList /> : <NothingYet query={events} />}
      {...nextRide}
    />
  );
}

function EventList() {
  const { t } = useTranslation('events');
  const router = useRouter();
  const config = useConfigStore((state) => state.config);
  const events = useEvents().data?.items ?? [];
  const rides = useRideSummaries().data?.items ?? [];
  const weeks = groupByWeek(events, useNow());
  const devotional = devotionalFor(config, 'empty_state');
  const open = (id: string) => router.push({ pathname: '/event/[id]', params: { id } });
  if (weeks.length === 0) {
    return <EmptyState devotional={devotional}>{t('empty')}</EmptyState>;
  }
  return weeks.map((group) => (
    <View key={group.week}>
      <Heading>{t(`weeks.${group.week}`)}</Heading>
      {group.events.map(({ id, title, starts_at, venue_name }) => (
        <EventRow
          key={id}
          title={title}
          startsAt={new Date(starts_at)}
          venue={venue_name}
          figure={figureOf(title)}
          involvement={involvementIn(rides.find(({ event }) => event.id === id))}
          onPress={() => open(id)}
        />
      ))}
    </View>
  ));
}
