import { useLocalSearchParams, useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { BookingRead } from '@/api/generated/model';
import { ApiProblem } from '@/api/problem';
import { NothingYet } from '@/features/events';
import { isId, useBooking, useCounterpartName } from '@/features/rides';
import { AppText, ErrorText, OfflineMessage, Screen } from '@/ui';

interface AboutPersonProps {
  title: string;
  offlineText: string;
  /** Something is being sent, and its answer belongs on this page: "Voltar" waits for it. */
  busy?: boolean;
  children: (booking: BookingRead, name: string) => ReactNode;
}

/**
 * A page about the other person of a booking of mine, which is the only way to name them to the
 * API. It says the same for every booking, also when one of the two blocked the other.
 */
export function AboutPerson({ title, offlineText, busy = false, children }: AboutPersonProps) {
  const { t } = useTranslation('errors');
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useBooking(id);
  const nameOf = useCounterpartName();
  const { data: booking, error } = query;
  const isGone = !isId(id) || (error instanceof ApiProblem && error.status === 404);
  const name = booking && nameOf(booking);
  const onBack = () => {
    if (busy) return;
    if (router.canGoBack()) router.back();
    else router.replace('/events');
  };
  return (
    <Screen
      title={title}
      onBack={onBack}
      message={booking && <OfflineMessage updatedAt={null} />}
      content={
        booking && name !== undefined ? (
          children(booking, name)
        ) : isGone ? (
          <ErrorText>{t('ride-gone')}</ErrorText>
        ) : (
          <NothingYet query={query} offlineText={offlineText} />
        )
      }
    >
      {name !== undefined && <AppText color="onHeader">{name}</AppText>}
    </Screen>
  );
}
