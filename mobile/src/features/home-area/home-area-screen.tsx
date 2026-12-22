import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';

import { problemMessageKey } from '@/api/problem';
import { useEvents } from '@/features/events';
import { track } from '@/lib/analytics';
import { areaOf, locateOnce, willAskForPermission, type Point } from '@/lib/location';
import {
  AppText,
  ErrorText,
  FullScreen,
  Heading,
  LineAction,
  Message,
  OfflineMessage,
  OnlineSignpost,
  Overlay,
  RegionMap,
  Screen,
  Signpost,
  TextRow,
} from '@/ui';

import { PointPicker } from './point-picker';
import { useMyLocation, useSaveLocation } from './use-my-location';

type Method = 'gps' | 'pin';
/** What lies over the screen: the reason for the phone's question (S-80), or the map. */
type Over = { kind: 'explainer' } | { kind: 'picker'; found: Point | null; approximate: boolean };
const methodOf = ({ found }: { found: Point | null }): Method => (found === null ? 'pin' : 'gps');
const myRegion = (place: Point) => ({ id: 'you', name: null, point: areaOf(place) });
type Trouble = 'denied' | 'blocked' | 'unavailable';

/** S-32, with S-80 in front of the phone's own question. Opened from an event and from Perfil. */
export function HomeAreaScreen() {
  const { t } = useTranslation(['homeArea', 'errors']);
  const router = useRouter();
  const location = useMyLocation().data;
  const save = useSaveLocation();
  const [over, setOver] = useState<Over | null>(null);
  const [locating, setLocating] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [draft, setDraft] = useState<{ point: Point; method: Method } | null>(null);
  const [changesLeft, setChangesLeft] = useState<number | null>(null);
  // The events are usually loaded already, and their place is the best guess for the city.
  const venue = useEvents().data?.items.find((event) => event.venue_point)?.venue_point ?? null;

  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/profile'));
  /** The phone may answer after the member went back or chose the map: then nobody waits for it. */
  const search = useRef(0);
  const stopSearch = () => {
    search.current += 1;
    setLocating(false);
  };
  const close = () => {
    stopSearch();
    setOver(null);
  };
  const openMap = (found: Point | null = null, approximate = false) => {
    stopSearch();
    setOver({ kind: 'picker', found, approximate });
  };

  const locate = async () => {
    const mine = (search.current += 1);
    setTrouble(null);
    setLocating(true);
    const located = await locateOnce();
    if (search.current !== mine) return;
    if (located.kind !== 'found') close();
    if (located.kind === 'found') openMap(located.point, located.approximate);
    else if (located.kind === 'denied') setTrouble(located.blocked ? 'blocked' : 'denied');
    else setTrouble('unavailable');
  };
  const askForGps = async () => {
    if (await willAskForPermission().catch(() => true)) setOver({ kind: 'explainer' });
    else await locate();
  };
  const send = async () => {
    if (draft === null || save.isPending) return;
    // The sentence above the action says what went wrong.
    const saved = await save.submit(draft.point).catch(() => null);
    if (saved === null) return;
    track('home_area_set', { method: draft.method });
    setDraft(null);
    setChangesLeft(saved.changes_left_today);
  };

  const limited = location?.changes_left_today === 0;
  const limit = limited && { disabled: true, reason: t('errors:location-change-limit') };
  const gps = {
    label: t('useGps'),
    onPress: () => void askForGps(),
    ...(locating && { disabled: true, reason: t('locating') }),
    ...limit,
  };

  const choose = (
    <>
      {location?.area_point && !limited && (
        <AppText>{t('defined', { count: location.changes_left_today })}</AppText>
      )}
      {trouble !== null && (
        <ErrorText>{t(trouble === 'unavailable' ? 'notFound' : 'denied')}</ErrorText>
      )}
      {trouble === null ? (
        <>
          <Signpost {...gps} />
          {!limited && !locating && <LineAction label={t('useMap')} onPress={() => openMap()} />}
        </>
      ) : (
        <>
          <Signpost label={t('useMap')} onPress={() => openMap()} {...limit} />
          {trouble === 'blocked' && (
            <TextRow label={t('settings')} onPress={() => void Linking.openSettings()} />
          )}
          {/* Also when it is blocked: it works after a visit to the settings. */}
          {!limited && !locating && (
            <LineAction label={t('useGps')} onPress={() => void askForGps()} />
          )}
        </>
      )}
    </>
  );
  const preview = draft && (
    <>
      <Heading>{t('preview.heading')}</Heading>
      <View style={styles.preview}>
        <RegionMap still regions={[myRegion(draft.point)]} />
      </View>
      <AppText>{t('preview.body')}</AppText>
      <OnlineSignpost
        label={t('preview.save')}
        busy={save.isPending}
        disabled={limited}
        error={save.error && t(problemMessageKey(save.error))}
        onPress={() => void send()}
      />
      <LineAction
        label={t('preview.again')}
        onPress={() => {
          save.reset();
          setDraft(null);
        }}
      />
    </>
  );
  return (
    <>
      <Screen
        title={t('title')}
        onBack={onBack}
        message={
          <>
            <OfflineMessage updatedAt={null} />
            {changesLeft !== null && <Message>{t('saved', { count: changesLeft })}</Message>}
          </>
        }
        content={
          <>
            <AppText>{t('intro')}</AppText>
            {changesLeft !== null ? (
              <Signpost label={t('done')} onPress={onBack} />
            ) : (
              (preview ?? choose)
            )}
          </>
        }
      />
      {over !== null && (
        <Overlay onBack={close}>
          {over.kind === 'explainer' ? (
            <FullScreen title={t('explainer.title')} onBack={close}>
              <AppText>{t('explainer.body')}</AppText>
              <Signpost
                label={t('explainer.continue')}
                {...(locating && { disabled: true, reason: t('locating') })}
                onPress={() => void locate()}
              />
              <LineAction label={t('useMap')} onPress={() => openMap()} />
            </FullScreen>
          ) : (
            <PointPicker
              start={over.found ?? location?.area_point ?? venue}
              exact={over.found !== null}
              {...(over.approximate && { help: t('picker.approximate') })}
              onClose={close}
              onConfirm={(point) => {
                setDraft({ point, method: methodOf(over) });
                close();
              }}
            />
          )}
        </Overlay>
      )}
    </>
  );
}

const styles = StyleSheet.create({ preview: { minHeight: 280 } });
