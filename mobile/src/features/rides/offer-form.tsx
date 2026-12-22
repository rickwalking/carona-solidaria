import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { Direction, OfferRead } from '@/api/generated/model';
import { useProfile } from '@/features/auth';
import { DataMessage, useMyRides, useNow } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { formatDate, hourAndMinute, isSameDay } from '@/lib/format';
import { areaOf, type Point } from '@/lib/location';
import type { CachedEvent } from '@/lib/query/persistence';
import {
  AppText,
  Car,
  Counter,
  Heading,
  Message,
  Notice,
  OnlineSignpost,
  RegionMap,
  RideRow,
  Screen,
  space,
  TextField,
  useTextScale,
} from '@/ui';

import { departureAt, fitsEvent, usualDeparture, type TypedTime } from './departure';
import { DirectionField, useTakenReasons } from './direction-field';
import { useWhen } from './facts';
import { PlaceField } from './place-field';
import { useRidesOf } from './queries';
import { departureOf, directionsToDrive, MAX_PEOPLE } from './ride';
import { TimeField } from './time-field';
import { useYou } from './use-you';

const USUAL_SEATS = 3;
const CAR_MAX = 80;
const NOTES_MAX = 200;
const CAR_LENGTH = 144;

export interface OfferValues {
  direction: Direction;
  departure: Date;
  seats: number;
  car: string;
  notes: string;
  /** Exact, for the API only. Null: the saved place, or the one that the offer has. */
  origin: Point | null;
}

interface OfferFormProps {
  title: string;
  event: Omit<CachedEvent, 'description'>;
  /** Set while it is changed instead of made. The fields keep the values of the first one. */
  offer?: OfferRead;
  sendLabel: string;
  busy: boolean;
  error: (direction: Direction) => string | null;
  /** `start`: the offer that the fields were filled from. */
  onSend: (values: OfferValues, start: OfferRead | undefined) => void;
  onBack: () => void;
}

const partsOf = (time: Date): TypedTime => {
  const { hour, minute } = hourAndMinute(time);
  return { hour: String(hour), minute };
};

/** The form of S-35 and S-42. */
export function OfferForm({
  title,
  event,
  offer,
  sendLabel,
  busy,
  error,
  onSend,
  onBack,
}: OfferFormProps) {
  const { t } = useTranslation(['rides', 'errors']);
  const you = useYou();
  const now = useNow();
  const when = useWhen(event);
  const rides = useMyRides();
  const area = useMyLocation().data?.area_point;
  const { stacked } = useTextScale();
  const choice = directionsToDrive(useRidesOf(event.id), offer);
  const [opened] = useState(() => new Date());
  // My offer can be read again while the form is open: only what I change may differ from this.
  const [start] = useState(offer);
  const [chosen, setChosen] = useState<Direction | null>(offer?.direction ?? null);
  const [typed, setTyped] = useState<TypedTime | null>(null);
  const [seats, setSeats] = useState(offer?.seats_total ?? USUAL_SEATS);
  const [car, setCar] = useState(offer?.vehicle_description ?? '');
  const [notes, setNotes] = useState(offer?.notes ?? '');
  const [origin, setOrigin] = useState<Point | null>(null);
  const [tried, setTried] = useState(false);

  // Never another way than the one I chose or sent, also when it is taken meanwhile: a second
  // try after a lost answer would offer something else.
  const direction = chosen ?? choice.initial;
  const reasons = useTakenReasons(choice);
  const reason = direction === null ? Object.values(reasons)[0] : reasons[direction];
  const isTaken = direction === null || reason !== undefined;

  const isWayBack = direction === 'from_event';
  // An event that was moved leaves the offer behind, on the old day.
  const isBehind = start !== undefined && !fitsEvent(event, start);
  const kept = isBehind ? undefined : start;
  // An offer only for the way back has no time that anybody chose.
  const first =
    kept && kept.direction !== 'from_event'
      ? new Date(kept.departure_at)
      : usualDeparture(event, opened);
  const time = typed === null ? first : departureAt(event, typed);
  // Nobody knows when the event is really over: a way back leaves at its planned end.
  const planned = new Date(kept?.direction === 'from_event' ? kept.departure_at : event.ends_at);
  const departure = isWayBack ? planned : time;
  const timeError =
    isWayBack || (time !== null && time > now)
      ? null
      : t(time === null ? 'errors:invalid-departure' : 'rides:offerForm.timePast');

  const taken = offer?.seats_taken ?? 0;
  const isBelow = seats < taken;
  const carText = car.replace(/\s+/g, ' ').trim();
  const isPlaceMissing = !offer && origin === null && area === null;
  const people = offer?.bookings.filter(({ status }) => status === 'accepted') ?? [];
  const isMoved =
    start !== undefined &&
    people.length > 0 &&
    (origin !== null || departure?.getTime() !== Date.parse(start.departure_at));
  const isWrong = timeError !== null || isBelow || carText === '' || isPlaceMissing;

  const send = () => {
    setTried(true);
    if (isTaken || isWrong || departure === null) return;
    setChosen(direction);
    onSend({ direction, departure, seats, car: carText, notes: notes.trim(), origin }, start);
  };
  const sendError = busy || direction === null ? null : error(direction);
  const region = origin === null ? (offer?.origin_area_point ?? area) : areaOf(origin);
  const floor =
    taken > 0 && seats <= taken ? t('rides:offerForm.seatsFloor', { count: taken }) : null;
  return (
    <Screen
      title={title}
      onBack={onBack}
      message={<DataMessage events={rides} />}
      content={
        <>
          <DirectionField
            choice={choice}
            value={direction}
            onChange={setChosen}
            label={t('rides:offerForm.direction')}
          />
          {isBehind && <AppText variant="strong">{t('rides:offerForm.eventMoved')}</AppText>}
          {!isWayBack && (
            <TimeField
              value={typed ?? partsOf(first)}
              onChange={setTyped}
              time={time}
              error={timeError}
              tried={tried}
            />
          )}
          {!isWayBack && time !== null && !isSameDay(time, new Date(event.starts_at)) && (
            <AppText variant="strong">
              {t('rides:manage.leavesOn', { date: formatDate(time).toLowerCase() })}
            </AppText>
          )}
          {direction !== 'to_event' && <AppText>{t('rides:offerForm.wayBack')}</AppText>}
          <PlaceField
            kind="origin"
            you={you}
            value={origin}
            onChange={setOrigin}
            near={offer?.origin_area_point ?? event.venue_point ?? null}
            kept={offer && { value: t('rides:origin.kept'), undo: t('rides:origin.useKept') }}
            error={tried && isPlaceMissing ? t('rides:origin.required') : null}
          />
          <View style={!stacked && styles.beside}>
            <Counter
              label={t(offer ? 'rides:offerForm.seatsOffered' : 'rides:offerForm.seats')}
              value={seats}
              min={Math.max(1, Math.min(taken, seats))}
              max={MAX_PEOPLE}
              onChange={setSeats}
              error={isBelow ? floor : null}
              style={!stacked && styles.counter}
            />
            <Car
              driver={null}
              direction={direction ?? 'round_trip'}
              offered={Math.max(seats, taken)}
              taken={taken}
              length={CAR_LENGTH}
            />
          </View>
          {floor !== null && !isBelow && <AppText variant="strong">{floor}</AppText>}
        </>
      }
      ending={{
        label: t('rides:offerForm.continue'),
        content: (
          <>
            <TextField
              label={t('rides:offerForm.car')}
              help={t('rides:offerForm.carHelp')}
              value={car}
              onChangeText={setCar}
              maxLength={CAR_MAX}
              error={tried && carText === '' ? t('rides:offerForm.carRequired') : null}
            />
            <TextField
              label={t('rides:offerForm.notes')}
              help={t('rides:offerForm.notesHelp')}
              value={notes}
              onChangeText={setNotes}
              maxLength={NOTES_MAX}
              multiline
            />
            {offer?.notes_hidden && <AppText>{t('rides:offerForm.notesHidden')}</AppText>}
            <Preview
              direction={direction}
              departure={departure ?? first}
              free={Math.max(0, seats - taken)}
              region={region ?? null}
            />
            {isMoved && <AppText variant="strong">{t('rides:offerForm.moved')}</AppText>}
            {tried && isWrong && <Message kind="error">{t('rides:offerForm.check')}</Message>}
            <Notice you={you}>{t('rides:offerForm.privacy')}</Notice>
            <OnlineSignpost
              label={sendLabel}
              busy={busy}
              error={sendError}
              {...(isTaken && { disabled: true, reason })}
              onPress={send}
            />
          </>
        ),
      }}
    >
      <AppText color="onHeader">{event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}

const ME = 'me';

interface PreviewProps {
  direction: Direction | null;
  departure: Date;
  free: number;
  region: Point | null;
}

/** My offer as others get it. No distance: it is another one for each of them. */
function Preview({ direction, departure, free, region }: PreviewProps): ReactNode {
  const { t } = useTranslation('rides');
  const name = useProfile().data?.name?.trim().split(/\s+/)[0];
  if (direction === null) return null;
  return (
    <View style={{ gap: space.s }}>
      <Heading>{t('offerForm.preview')}</Heading>
      <RideRow
        name={name ?? t('driver')}
        direction={direction}
        departure={departureOf({ direction, departure_at: departure.toISOString() })}
        freeSeats={free}
        line={false}
      />
      {region && (
        // The map takes its first view from the region, so another region is another map.
        <View key={`${region.lat} ${region.lng}`} style={styles.map}>
          <RegionMap still regions={[{ id: ME, name: null, point: region }]} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
  counter: { flex: 1 },
  map: { minHeight: 240 },
});
