import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import type { NearbyRequestPublic } from '@/api/generated/model';
import { ApiProblem } from '@/api/problem';
import type { EventRidesSlot } from '@/features/events';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { AppText, EmptyState, HalfFigure, Heading, Icon, Row, space } from '@/ui';

import { useDistance } from './facts';
import { NearbyList } from './nearby-list';
import { usePassengerName } from './offer-row';
import { peopleOf, peopleSum, peopleText } from './people';
import { useNearbyRequests, useRidesOf } from './queries';
import { toInvite } from './routes';

/** Who asks for a ride around my region. Only for a driver with an open offer for the event. */
export function RequestsNearby({ event, onClosed }: EventRidesSlot) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const queryClient = useQueryClient();
  const nearby = useNearbyRequests(event.id);
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'empty_state'));
  const invited = useRidesOf(event.id)
    ?.offers.flatMap(({ bookings }) => bookings)
    .filter(({ status }) => status === 'pending')
    .map(({ request_id }) => request_id);
  const needsOffer = nearby.error instanceof ApiProblem && nearby.error.type === 'offer-required';
  useEffect(() => {
    // My offer is full, gone or has left meanwhile. Once my rides say so, this list goes away.
    if (needsOffer) void queryClient.invalidateQueries({ queryKey: getListMyRidesQueryKey() });
  }, [needsOffer, queryClient]);
  return (
    <NearbyList
      heading={t('requests.heading')}
      offlineText={t('requests.offline')}
      nearby={nearby}
      onClosed={onClosed}
    >
      {({ items, failure }) => (
        <>
          <Heading>{t('requests.heading')}</Heading>
          {failure}
          {items.length === 0 ? (
            <EmptyState devotional={devotional}>{t('requests.empty')}</EmptyState>
          ) : (
            <View>
              {[...items]
                .sort((one, other) => one.distance_m - other.distance_m)
                .map((request, index) => (
                  <RequestRow
                    key={request.id}
                    request={request}
                    invited={invited?.includes(request.id) === true}
                    line={index < items.length - 1}
                    onPress={() => router.push(toInvite(request.id, event.id))}
                  />
                ))}
            </View>
          )}
        </>
      )}
    </NearbyList>
  );
}

interface RequestRowProps {
  request: NearbyRequestPublic;
  invited: boolean;
  line: boolean;
  onPress: () => void;
}

const HALF = 28;

/** The first name, the people and roughly where: a driver sees no more before an answer. */
function RequestRow({ request, invited, line, onPress }: RequestRowProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const distance = useDistance();
  const name = usePassengerName()(request.passenger);
  const people = peopleOf(request.seats_needed, request.accompanying_minors);
  const km = request.distance_m / 1000;
  const note = invited ? t('rides:requests.invited') : null;
  const spoken = [
    name,
    peopleText(t, people),
    t(`ui:directionSpoken.${request.direction}`),
    t('ui:ride.spokenDistance', { count: Math.round(km) }),
    ...(note === null ? [] : [note]),
  ].join(', ');
  return (
    <Row spoken={`${spoken}.`} onPress={onPress} seed={request.id} line={line}>
      <HalfFigure tile={request.passenger.tile} side="right" radius={HALF} />
      <View style={styles.words}>
        <AppText variant="head">{name}</AppText>
        <AppText variant="strong">{peopleSum(t, people)}</AppText>
        <AppText>{[t(`ui:direction.${request.direction}`), distance(km)].join(SEPARATOR)}</AppText>
        {note !== null && <AppText variant="strong">{note}</AppText>}
      </View>
      <Icon name="open" height={32} />
    </Row>
  );
}

const SEPARATOR = ' · ';

const styles = StyleSheet.create({ words: { flex: 1, paddingLeft: space.s } });
