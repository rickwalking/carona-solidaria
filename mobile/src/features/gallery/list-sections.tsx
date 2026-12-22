import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EmptyState,
  EventRow,
  LineAction,
  Loading,
  MapRegion,
  RideRow,
  TabBar,
  type TabItem,
} from '@/ui';

import { YOU } from './drawing-sections';
import { Section, Shelf } from './section';

const nothing = () => undefined;
const SUNDAY = new Date('2027-01-10T09:00:00-03:00');
const WEDNESDAY = new Date('2027-01-06T19:30:00-03:00');
const DEPARTURE = new Date('2027-01-10T08:15:00-03:00');

export function ListSections() {
  const { t } = useTranslation(['gallery', 'events', 'rides', 'inbox', 'profile']);
  const [tab, setTab] = useState('rides');
  const [marcos, helena, paulo] = [t('names.marcos'), t('names.helena'), t('names.paulo')];
  const venue = t('event.venue');
  const tabs: TabItem[] = [
    { key: 'events', label: t('events:tab'), figure: 'events' },
    {
      key: 'rides',
      label: t('rides:tab'),
      figure: 'rides',
      badge: 2,
      badgeLabel: t('badge'),
    },
    { key: 'inbox', label: t('inbox:tab'), figure: 'inbox', badge: 12, badgeLabel: t('badge') },
    { key: 'profile', label: t('profile:tab'), figure: 'profile' },
  ];
  return (
    <>
      <Section title={t('sections.event')}>
        <EventRow
          title={t('event.worship')}
          startsAt={SUNDAY}
          venue={venue}
          figure="culto"
          involvement="rider"
          line
          onPress={nothing}
        />
        <EventRow
          title={t('event.prayer')}
          startsAt={WEDNESDAY}
          venue={venue}
          figure="oracao"
          onPress={nothing}
        />
      </Section>
      <Section title={t('sections.ride')}>
        <RideRow
          name={marcos}
          direction="round_trip"
          departure={DEPARTURE}
          freeSeats={4}
          distanceKm={2}
          onPress={nothing}
        />
        <RideRow
          name={helena}
          direction="to_event"
          departure={DEPARTURE}
          freeSeats={1}
          offeredSeats={3}
          distanceKm={2}
          onPress={nothing}
        />
        <RideRow
          name={paulo}
          direction="from_event"
          departure="after_event"
          freeSeats={0}
          offeredSeats={3}
          line={false}
          onPress={nothing}
        />
      </Section>
      <Section title={t('sections.map')}>
        <Shelf>
          <MapRegion name={null} />
          <MapRegion name={helena} distanceKm={2} onPress={nothing} />
          <MapRegion name={marcos} distanceKm={2} selected onPress={nothing} />
        </Shelf>
      </Section>
      <Section title={t('sections.devotional')}>
        <EmptyState
          action={<LineAction label={t('actions.offer')} onPress={nothing} />}
          devotional={{ text: t('devotional.text'), reference: t('devotional.reference') }}
        >
          {t('empty')}
        </EmptyState>
      </Section>
      <Section title={t('sections.loading')}>
        <Loading what="events" />
      </Section>
      <Section title={t('sections.tabs')}>
        <TabBar items={tabs} selected={tab} onSelect={setTab} you={YOU} />
      </Section>
    </>
  );
}
