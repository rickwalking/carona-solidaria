import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo } from 'react-native';

import { blockCounterpart, getListMyBlocksQueryKey } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { useRideAction, type SafetyOrigin } from '@/features/rides';
import { hideBlocked } from '@/lib/query/blocked';
import { AppText, OnlineSignpost } from '@/ui';

import { AboutPerson } from './about-person';

/** S-71 */
export function BlockScreen() {
  const { t } = useTranslation('safety');
  return (
    <AboutPerson title={t('block.action')} offlineText={t('block.offline')}>
      {(booking, name) => <Block booking={booking} name={name} />}
    </AboutPerson>
  );
}

function Block({ booking, name }: { booking: BookingRead; name: string }) {
  const { t } = useTranslation(['safety', 'errors']);
  const router = useRouter();
  const client = useQueryClient();
  const { from } = useLocalSearchParams<{ from?: SafetyOrigin }>();
  /** To the list before: my offer, or whatever led to the page of this booking. */
  const leave = () => {
    if (router.canGoBack()) router.dismiss(from === 'offer' ? 1 : 2);
    else router.replace('/events');
  };
  const { run, busy, error } = useRideAction(
    (_: void, request) => blockCounterpart(booking.id, request),
    () => {
      hideBlocked(client, booking);
      void client.invalidateQueries({ queryKey: getListMyBlocksQueryKey() });
      AccessibilityInfo.announceForAccessibility(t('safety:block.done'));
      leave();
    },
  );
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
        onPress={() => void run()}
      />
    </>
  );
}
