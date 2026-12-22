import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ApiProblem } from '@/api/problem';
import type { EventRides } from '@/api/generated/model';
import { formatDate, formatTime, isSameDay, speakDate, speakTime } from '@/lib/format';
import type { CachedEvent } from '@/lib/query/persistence';
import { AppText, ErrorText, EventFigure, layout, Message, Screen } from '@/ui';

import { Venue } from './directions';
import { closedState, figureOf, LEGS, legStatus, type Leg } from './event';
import { DataMessage, isUnreachable, NothingYet, usePullToRefresh } from './load-state';
import { isEventId, useEvent, useMyRides } from './queries';
import { useNow } from './use-now';

export interface EventRidesSlot {
  event: CachedEvent;
  /** The API answered `event-closed`: the event was cancelled or ended meanwhile. */
  onClosed: () => void;
}

interface EventScreenProps {
  /** Choices and offers (CS-017 to CS-019). Not there once the event is cancelled or over. */
  rides?: (slot: EventRidesSlot) => ReactNode;
}

const FIGURE = 150;
const isGone = (error: Error | null) => error instanceof ApiProblem && error.status === 404;

/** S-31 */
export function EventScreen({ rides: ridesSlot }: EventScreenProps) {
  const { t } = useTranslation(['events', 'errors']);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useEvent(id);
  const rides = useMyRides();
  const now = useNow();
  const refreshControl = usePullToRefresh([query, rides]);
  const [refused, setRefused] = useState(false);
  // Opened by a link there is nothing to go back to.
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));

  if (!isEventId(id) || isGone(query.error)) {
    return (
      <Screen
        title={t('events:detail.title')}
        onBack={onBack}
        content={<ErrorText>{t('events:detail.gone')}</ErrorText>}
      />
    );
  }
  const event = query.data;
  if (!event) {
    return (
      <Screen
        title={t('events:detail.title')}
        onBack={onBack}
        refreshControl={refreshControl}
        content={<NothingYet query={query} />}
      />
    );
  }

  const closed = closedState(event, now);
  const mine = rides.data?.items.find((item) => item.event.id === event.id);
  const onClosed = () => {
    setRefused(true);
    void query.refetch();
  };
  return (
    <Screen
      title={event.title}
      onBack={onBack}
      refreshControl={refreshControl}
      figureSize={FIGURE}
      figure={(size) => (
        <EventFigure
          kind={figureOf(event.title)}
          size={size}
          on="header"
          // It runs off the edge of the screen.
          style={{ marginRight: -layout.screenMargin - size / 5 }}
        />
      )}
      message={<DataMessage events={query} rides={closed === null ? rides : undefined} />}
      content={
        <>
          {closed !== null && <AppText>{t(`events:closedHelp.${closed}`)}</AppText>}
          {closed === null && refused && <Message kind="error">{t('errors:event-closed')}</Message>}
          <Venue event={event} unreachable={isUnreachable(query)} />
          {event.description && <AppText>{event.description}</AppText>}
          {closed === null && mine && <MyLegs rides={mine} />}
          {closed === null && !refused && ridesSlot?.({ event, onClosed })}
        </>
      }
    >
      <When event={event} />
      {closed !== null && (
        <AppText variant="strong" color="onHeader">
          {t(`events:closed.${closed}`)}
        </AppText>
      )}
    </Screen>
  );
}

function When({ event }: { event: CachedEvent }) {
  const { t } = useTranslation('events');
  const [start, end] = [new Date(event.starts_at), new Date(event.ends_at)];
  const [startTime, endTime] = [formatTime(start), formatTime(end)];
  const oneDay = isSameDay(start, end);
  const lines = oneDay
    ? [formatDate(start), t('detail.hours', { start: startTime, end: endTime })]
    : [
        t('detail.starts', { date: formatDate(start), time: startTime }),
        t('detail.until', { date: formatDate(end).toLowerCase(), time: endTime }),
      ];
  const spoken = oneDay
    ? t('detail.spokenHours', {
        date: speakDate(start),
        start: speakTime(start),
        end: speakTime(end),
      })
    : t('detail.spokenDays', {
        startDate: speakDate(start),
        startTime: speakTime(start),
        endDate: speakDate(end),
        endTime: speakTime(end),
      });
  return (
    <View accessible accessibilityLabel={spoken}>
      {lines.map((line) => (
        <AppText key={line} color="onHeader">
          {line}
        </AppText>
      ))}
    </View>
  );
}

const BETWEEN_LEGS = ' · ';

/** "Ida: você vai com Marcos (confirmada) · Volta: ainda sem carona" */
function MyLegs({ rides }: { rides: EventRides }) {
  const { t } = useTranslation(['events', 'ui']);
  const statusText = (leg: Leg) => {
    const status = legStatus(rides, leg);
    if (status.kind !== 'riding' && status.kind !== 'invited')
      return t(`events:leg.${status.kind}`);
    return status.name === null
      ? t(`events:legUnnamed.${status.kind}`)
      : t(`events:leg.${status.kind}`, { name: status.name });
  };
  if (LEGS.every((leg) => legStatus(rides, leg).kind === 'none')) return null;
  const legs = LEGS.map((leg) =>
    t('events:leg.line', { leg: t(`ui:direction.${leg}`), status: statusText(leg) }),
  );
  return (
    <AppText variant="strong" accessibilityLabel={`${legs.join('. ')}.`}>
      {legs.join(BETWEEN_LEGS)}
    </AppText>
  );
}
