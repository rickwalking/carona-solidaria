import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { markNoShow } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { LineAction, Message, space } from '@/ui';

import { ConfirmAction } from './confirm-action';
import { useRideAction } from './queries';
import { toBlock, toReport, type SafetyOrigin } from './routes';

/**
 * The other person of a confirmed ride did not come (EC-B8). The answer is the same whether this
 * counted or a mark was there already, and nothing about a mark is shown or kept.
 */
export function NoShow({ booking, name }: { booking: BookingRead; name: string }) {
  const { t } = useTranslation(['safety', 'errors']);
  const [sent, setSent] = useState(0);
  const { run, busy, error } = useRideAction(
    (_: void, request) => markNoShow(booking.id, request),
    () => setSent((times) => times + 1),
  );
  return (
    <View style={{ gap: space.m }}>
      {sent > 0 && (
        <Message key={`sent-${sent}`} kind="success">
          {t('safety:noShow.done')}
        </Message>
      )}
      <ConfirmAction
        key={sent}
        label={t('safety:noShow.action')}
        confirmLabel={t('safety:noShow.confirm', { name })}
        keepLabel={t('safety:noShow.keep')}
        about={name}
        consequence={t('safety:noShow.note')}
        busy={busy}
        error={error && t(problemMessageKey(error, 'ride'))}
        onConfirm={() => void run()}
      />
    </View>
  );
}

interface AboutPersonProps {
  booking: BookingRead;
  name: string;
}

/** The ways to S-70 and S-71. The same for every booking, whoever blocked or reported whom. */
export function ReportAndBlock({
  booking,
  name,
  from,
}: AboutPersonProps & { from?: SafetyOrigin }) {
  const { t } = useTranslation(['safety', 'rides']);
  const router = useRouter();
  const spoken = (action: string) => t('rides:manage.actionFor', { action, name });
  const [report, block] = [t('safety:report.action'), t('safety:block.action')];
  return (
    <View style={{ gap: space.s }}>
      <LineAction
        quiet
        label={report}
        accessibilityLabel={spoken(report)}
        onPress={() => router.push(toReport(booking.id, from))}
      />
      <LineAction
        quiet
        label={block}
        accessibilityLabel={spoken(block)}
        onPress={() => router.push(toBlock(booking.id, from))}
      />
    </View>
  );
}

const FROM_OFFER: SafetyOrigin = 'offer';

/** "Mais opções" of one person on a page with several. */
export function MoreAboutPassenger({ booking, name }: AboutPersonProps) {
  const { t } = useTranslation(['ui', 'rides']);
  const [open, setOpen] = useState(false);
  if (open) return <ReportAndBlock booking={booking} name={name} from={FROM_OFFER} />;
  const label = t('ui:more');
  return (
    <LineAction
      quiet
      label={label}
      accessibilityLabel={t('rides:manage.actionFor', { action: label, name })}
      onPress={() => setOpen(true)}
    />
  );
}
