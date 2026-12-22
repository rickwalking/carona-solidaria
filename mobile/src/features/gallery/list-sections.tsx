import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  EmptyState,
  EventFigure,
  EventRow,
  FullScreen,
  Header,
  LineAction,
  Loading,
  MapRegion,
  MeetingMap,
  Overlay,
  PinMap,
  RegionMap,
  RideRow,
  TabBar,
  TextRow,
  type TabItem,
} from '@/ui';

import { YOU } from './drawing-sections';
import { Section, Shelf } from './section';

const FIRST_TAB = 'events';
/** In the middle of the ocean: these people are made up. */
const VENUE = { lat: -10.5, lng: -20.25 };
const NORTH = { lat: -10.48, lng: -20.24 };
const EAST = { lat: -10.51, lng: -20.21 };
const YOUR_REGION = { id: 'you', name: null, point: NORTH };
const nothing = () => undefined;
const SUNDAY = new Date('2027-01-10T09:00:00-03:00');
const WEDNESDAY = new Date('2027-01-06T19:30:00-03:00');
const DEPARTURE = new Date('2027-01-10T08:15:00-03:00');

export function ListSections() {
  const { t } = useTranslation(['gallery', 'events', 'rides', 'inbox', 'profile']);
  const [tab, setTab] = useState('rides');
  const [onMap, setOnMap] = useState(false);
  const [marcos, helena, paulo] = [t('names.marcos'), t('names.helena'), t('names.paulo')];
  const venue = t('event.venue');
  const regions = [YOUR_REGION, { id: 'helena', name: helena, point: EAST, distanceKm: 2 }];
  const worship = { name: venue, point: VENUE, figure: 'culto' as const };
  const tabs: TabItem[] = [
    { key: FIRST_TAB, label: t('events:tab'), figure: 'events' },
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
  const marked = tabs.map((item) => ({ ...item, badge: 'mark' as const }));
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
          involvement="driver"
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
      <Section title={t('sections.rows')}>
        <TextRow label={t('row.open')} detail={t('row.detail')} onPress={nothing} />
        <TextRow tag label={t('row.region')} detail={t('row.missing')} onPress={nothing} />
        <TextRow label={t('row.plain')} detail={t('row.detail')} line={false} />
      </Section>
      <Section title={t('sections.map')}>
        <Shelf>
          <MapRegion name={null} />
          <MapRegion name={helena} distanceKm={2} onPress={nothing} />
          <MapRegion name={marcos} distanceKm={2} selected onPress={nothing} />
        </Shelf>
        <View>
          <RegionMap still regions={regions} venue={worship} />
        </View>
        <MeetingMap point={EAST} label={t('rides:manage.meetingPoint')} />
        <LineAction label={t('sections.map')} onPress={() => setOnMap(true)} />
        {onMap && (
          <Overlay onBack={() => setOnMap(false)}>
            <FullScreen
              title={t('sections.map')}
              onBack={() => setOnMap(false)}
              map={<PinMap start={NORTH} onMove={nothing} />}
            >
              <LineAction label={t('actions.offer')} onPress={() => setOnMap(false)} />
            </FullScreen>
          </Overlay>
        )}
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
      <Section title={t('sections.header')}>
        <Header
          title={t('event.worship')}
          onBack={nothing}
          onMore={nothing}
          figure={(size) => <EventFigure kind="culto" size={size} on="header" />}
          below={<LineAction label={t('actions.offer')} onPress={nothing} />}
        />
      </Section>
      <Section title={t('sections.tabs')}>
        <TabBar items={tabs} selected={tab} onSelect={setTab} you={YOU} />
        <TabBar items={marked} selected={FIRST_TAB} onSelect={nothing} you={null} />
      </Section>
    </>
  );
}
