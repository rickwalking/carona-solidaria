import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { blockCounterpart, getListMyBlocksQueryKey } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { isOutcomeUnknown } from '@/api/use-idempotent-mutation';
import { useTellAtLanding } from '@/features/landing';
import { useRideAction, type SafetyOrigin } from '@/features/rides';
import { hideBlocked } from '@/lib/query/blocked';
import { forgetReveals } from '@/lib/query/rides';
import { AppText, OnlineSignpost, ScreenMessage } from '@/ui';

import { AboutPerson } from './about-person';

/** S-71 */
export function BlockScreen() {
  const { t } = useTranslation('safety');
  const [busy, setBusy] = useState(false);
  return (
    // This page closes. The next one says that it was done.
    <ScreenMessage value={null}>
      <AboutPerson title={t('block.action')} offlineText={t('block.offline')} busy={busy}>
        {(booking, name) => <Block booking={booking} name={name} onBusy={setBusy} />}
      </AboutPerson>
    </ScreenMessage>
  );
}

/** S-33 of the same person, when the page of the booking was opened from there. */
const THEIR_OFFER = 'offer/[id]/index';

interface BlockProps {
  booking: BookingRead;
  name: string;
  onBusy: (busy: boolean) => void;
}

function Block({ booking, name, onBusy }: BlockProps) {
  const { t } = useTranslation(['safety', 'errors']);
  const router = useRouter();
  const client = useQueryClient();
  const tell = useTellAtLanding();
  const { from } = useLocalSearchParams<{ from?: SafetyOrigin }>();
  const navigation = useNavigation();
  // The system's own way back does not wait for the answer.
  const isHere = useRef(false);
  useFocusEffect(
    useCallback(() => {
      isHere.current = true;
      return () => {
        isHere.current = false;
      };
    }, []),
  );
  /** To the list before: my offer, or what led to the pages of this person. */
  const leave = () => {
    if (!isHere.current) return;
    if (!router.canGoBack()) {
      router.replace('/events');
      return;
    }
    const below = navigation.getState()?.routes.at(-3)?.name;
    router.dismiss(from === 'offer' ? 1 : below === THEIR_OFFER ? 3 : 2);
  };
  const { run, busy, error } = useRideAction(
    (_: void, request) => blockCounterpart(booking.id, request),
    () => {
      hideBlocked(client, booking);
      void client.invalidateQueries({ queryKey: getListMyBlocksQueryKey() });
      tell(t('safety:block.done'));
      leave();
    },
  );
  const send = async () => {
    onBusy(true);
    const failure = await run();
    onBusy(false);
    if (failure && isOutcomeUnknown(failure)) {
      // It may have been done, and then the contact must not stay. If not, it is loaded again.
      forgetReveals(client, booking.id);
      void client.invalidateQueries({ queryKey: getListMyBlocksQueryKey() });
    }
  };
  return (
    <>
      <AppText>{t('safety:block.effects.hidden')}</AppText>
      <AppText>{t('safety:block.effects.cancelled')}</AppText>
      <AppText>{t('safety:block.effects.untold')}</AppText>
      <OnlineSignpost
        label={
          booking.counterpart.first_name === null
            ? t('safety:block.sendUnnamed')
            : t('safety:block.send', { name })
        }
        busy={busy}
        error={error && t(problemMessageKey(error, 'ride'))}
        onPress={() => void send()}
      />
    </>
  );
}
