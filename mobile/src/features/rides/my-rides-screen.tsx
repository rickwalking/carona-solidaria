import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { DataMessage, NothingYet, useNow, usePullToRefresh, useWaysBack } from '@/features/events';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { formatDayAndMonth, formatTime, formatWeekday, speakDate, speakTime } from '@/lib/format';
import { useOnline } from '@/lib/query/online';
import { AppText, EmptyState, Filter, Heading, Screen, Signpost } from '@/ui';

import { MyRideRow } from './my-ride-row';
import { comingRides, pastRides, type RidesOfEvent } from './my-rides';
import { useAllRides } from './use-all-rides';

const PERIODS = ['coming', 'past'] as const;
type Period = (typeof PERIODS)[number];

/** S-40 */
export function MyRidesScreen() {
  const { t } = useTranslation(['rides', 'events']);
  const now = useNow();
  const online = useOnline();
  const [period, setPeriod] = useState<Period>('coming');
  const { rides, coming, past } = useAllRides(now);
  const refreshControl = usePullToRefresh([coming, past]);
  const isPast = period === 'past';
  const isKnown = rides !== undefined && (!isPast || past.data !== undefined);
  // Without the second list a way back may be missing. Offline there is only what was kept.
  const both = online ? { events: coming, rides: past } : { events: isPast ? past : coming };
  return (
    <Screen
      title={t('rides:title')}
      refreshControl={refreshControl}
      message={isKnown && <DataMessage {...both} />}
      content={
        <>
          <Filter<Period>
            label={t('rides:list.period')}
            value={period}
            onChange={setPeriod}
            options={PERIODS.map((value) => ({ value, label: t(`rides:list.${value}`) }))}
          />
          {!isKnown ? (
            <NothingYet
              query={rides === undefined ? coming : past}
              what="rides"
              offlineText={t(isPast ? 'events:offline.rides' : 'rides:list.offline')}
            />
          ) : isPast ? (
            <Past groups={pastRides(rides, now)} />
          ) : (
            <Coming groups={comingRides(rides, now)} />
          )}
        </>
      }
    />
  );
}

function Coming({ groups }: { groups: RidesOfEvent[] }) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'empty_state'));
  if (groups.length > 0) return groups.map((group) => <Group key={group.event.id} {...group} />);
  return (
    <EmptyState
      devotional={devotional}
      action={<Signpost label={t('list.seeEvents')} onPress={() => router.navigate('/events')} />}
    >
      {t('list.empty')}
    </EmptyState>
  );
}

function Past({ groups }: { groups: RidesOfEvent[] }) {
  const { t } = useTranslation('rides');
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'empty_state'));
  if (groups.length > 0) {
    return groups.map((group) => <Group key={group.event.id} past {...group} />);
  }
  return <EmptyState devotional={devotional}>{t('list.pastEmpty')}</EmptyState>;
}

/** An event with what I have for it. */
function Group({ event, rides, past = false }: RidesOfEvent & { past?: boolean }) {
  const { t } = useTranslation(['rides', 'events']);
  // "Minha oferta" still has these.
  const waysBack = useWaysBack(past).data?.flatMap(({ offers }) => offers.map(({ id }) => id));
  const start = new Date(event.starts_at);
  const cancelled = event.is_active ? [] : [t('events:closed.cancelled')];
  const day = `${formatWeekday(start)}, ${formatDayAndMonth(start)}`;
  return (
    <View>
      <Heading>{event.title}</Heading>
      <AppText
        accessibilityLabel={`${[speakDate(start), speakTime(start), ...cancelled].join(', ')}.`}
      >
        {[t('rides:when', { date: day, time: formatTime(start) }), ...cancelled].join(' · ')}
      </AppText>
      {rides.map((item, i) => (
        <MyRideRow
          key={item.ride.id}
          item={item}
          past={past}
          // The past is only to look at: a booking has its page, an old offer or request has none.
          opens={!past || item.kind === 'booking' || waysBack?.includes(item.ride.id) === true}
          line={i < rides.length - 1}
        />
      ))}
    </View>
  );
}
