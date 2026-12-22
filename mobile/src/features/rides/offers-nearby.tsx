import { useRouter } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { NearbyOfferPublic } from '@/api/generated/model';
import { ApiProblem, loadProblemKey } from '@/api/problem';
import { LEGS, type EventRidesSlot, type Leg } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { track } from '@/lib/analytics';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { useOnline } from '@/lib/query/online';
import {
  AppText,
  EmptyState,
  ErrorText,
  Filter,
  type FilterOption,
  Heading,
  LineAction,
  Loading,
  Signpost,
  space,
  useTextScale,
} from '@/ui';

import { OfferRow } from './offer-row';
import { OffersMap } from './offers-map';
import { useNearbyOffers, useRidesOf } from './queries';
import { covers } from './ride';
import { HOME_AREA, toOffer } from './routes';

interface OffersNearbyProps extends EventRidesSlot {
  /** Opens the request for a ride. Not there when I have something for every way. */
  onAsk?: (() => void) | undefined;
}

const typeOf = (error: unknown) => (error instanceof ApiProblem ? error.type : null);

/** The offers around my region, the nearest first. Never stored, so only with a connection. */
export function OffersNearby(props: OffersNearbyProps) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const router = useRouter();
  const online = useOnline();
  const location = useMyLocation();
  const nearby = useNearbyOffers(props.event.id);
  const area = location.data?.area_point ?? null;
  const { onClosed } = props;
  const problem = typeOf(nearby.error);
  useEffect(() => {
    // The event screen takes this part away then.
    if (problem === 'event-closed') onClosed();
  }, [problem, onClosed]);

  const heading = <Heading>{t('rides:nearby.heading')}</Heading>;
  if (!online) {
    return (
      <>
        {heading}
        <AppText>{t('rides:nearby.offline')}</AppText>
      </>
    );
  }
  if ((location.data && area === null) || problem === 'location-required') {
    return (
      <>
        {heading}
        <AppText>{t('rides:nearby.needsArea')}</AppText>
        <Signpost label={t('rides:nearby.setArea')} onPress={() => router.push(HOME_AREA)} />
      </>
    );
  }
  const error = location.data ? nearby.error : location.error;
  // The API may know another region than this phone does: both are read again.
  const retry = async () => {
    const { data } = await location.refetch();
    if (data?.area_point) await nearby.refetch();
  };
  const failure = error && typeOf(error) !== 'member-not-approved' && (
    <View>
      <ErrorText>{t(loadProblemKey(error))}</ErrorText>
      {typeOf(error) !== 'nearby-limit' && (
        <LineAction label={t('ui:retry')} onPress={() => void retry()} />
      )}
    </View>
  );
  if (!nearby.data || area === null) {
    return (
      <>
        {heading}
        {failure || <Loading what="rides" />}
      </>
    );
  }
  return <Offers {...props} offers={nearby.data.items} area={area} failure={failure} />;
}

interface OffersProps extends OffersNearbyProps {
  offers: readonly NearbyOfferPublic[];
  area: { lat: number; lng: number };
  /** Above the last results, which stay. */
  failure: ReactNode;
}

const ALL = 'all';
const ANY = 'any';
const MANY = 'many';

function Offers({ event, offers, area, failure, onAsk }: OffersProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const { stacked } = useTextScale();
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'empty_state'));
  const request = useRidesOf(event.id)?.requests.find(({ status }) => status === 'open');
  const [way, setWay] = useState<Leg | typeof ALL>(ALL);
  const [seats, setSeats] = useState<typeof ANY | typeof MANY>(ANY);
  const [onMap, setOnMap] = useState(false);

  // As many as I already said I need, or at least room for a second person.
  const needed = Math.max(2, request?.seats_needed ?? 2);
  const seatsMatter = offers.some((offer) => offer.seats_left < needed);
  const shown = offers
    .filter((offer) => way === ALL || covers(offer.direction, way))
    .filter((offer) => seats === ANY || !seatsMatter || offer.seats_left >= needed)
    .sort((one, other) => one.distance_m - other.distance_m);
  const open = ({ id }: NearbyOfferPublic) => {
    setOnMap(false);
    router.push(toOffer(id, event.id));
  };
  const openMap = () => {
    track('map_toggled', {});
    setOnMap(true);
  };
  const ways: FilterOption<Leg | typeof ALL>[] = [
    { value: ALL, label: t('rides:nearby.all') },
    ...LEGS.map((leg) => ({ value: leg, label: t(`ui:direction.${leg}`), direction: leg })),
  ];
  if (offers.length === 0) {
    return (
      <>
        <Heading>{t('rides:nearby.heading')}</Heading>
        {failure}
        <EmptyState
          devotional={devotional}
          action={onAsk && <LineAction label={t('rides:nearby.ask')} onPress={onAsk} />}
        >
          {t('rides:nearby.empty')}
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <View style={!stacked && styles.beside}>
        <Heading style={!stacked && styles.grow}>{t('rides:nearby.heading')}</Heading>
        <LineAction label={t('rides:nearby.openMap')} onPress={openMap} />
      </View>
      {failure}
      <Filter label={t('rides:nearby.filter')} value={way} onChange={setWay} options={ways} />
      {seatsMatter && (
        <Filter
          label={t('rides:nearby.seatsFilter')}
          value={seats}
          onChange={setSeats}
          options={[
            { value: ANY, label: t('rides:nearby.anySeats') },
            { value: MANY, label: t('rides:nearby.seats', { count: needed }) },
          ]}
        />
      )}
      <View>
        {shown.map((offer, index) => (
          <OfferRow
            key={offer.id}
            offer={offer}
            line={index < shown.length - 1}
            onPress={() => open(offer)}
          />
        ))}
        {shown.length === 0 && <AppText>{t('rides:nearby.noMatch')}</AppText>}
      </View>
      {onMap && (
        <OffersMap
          event={event}
          area={area}
          offers={shown}
          onOpen={open}
          onClose={() => setOnMap(false)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  grow: { flex: 1 },
});
