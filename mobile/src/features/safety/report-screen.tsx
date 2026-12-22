import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { reportCounterpart } from '@/api/generated/endpoints';
import { ReportReason, type ReportCreate } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import {
  toBlock,
  useOpenAddress,
  useRideAction,
  useYou,
  type SafetyOrigin,
} from '@/features/rides';
import { track } from '@/lib/analytics';
import {
  AppText,
  ErrorText,
  Filter,
  Heading,
  LineAction,
  Message,
  Notice,
  OnlineSignpost,
  space,
  TextField,
  TextRow,
} from '@/ui';

import { AboutPerson } from './about-person';

const DETAILS_MAX = 1000;
const EMERGENCY = 'tel:190';
const REASONS = Object.values(ReportReason);

/** The API refuses control characters, which can come with pasted text. */
const cleaned = (text: string) => text.replace(/[^\P{Cc}\n\r\t]/gu, '').trim();

/** S-70 */
export function ReportScreen() {
  const { t } = useTranslation('safety');
  const [sent, setSent] = useState(false);
  return (
    <AboutPerson title={t('report.action')} offlineText={t('report.offline')}>
      {({ id }) =>
        sent ? <Sent bookingId={id} /> : <Form bookingId={id} onSent={() => setSent(true)} />
      }
    </AboutPerson>
  );
}

/**
 * What the member writes is in the state of this form and in the request, nowhere else. Both are
 * gone with the form, so it leaves the screen once the report was sent.
 */
function Form({ bookingId, onSent }: { bookingId: string; onSent: () => void }) {
  const { t } = useTranslation(['safety', 'errors']);
  const you = useYou();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [missing, setMissing] = useState(false);
  const { run, busy, error } = useRideAction(
    (body: ReportCreate, request) => reportCounterpart(bookingId, body, request),
    () => {
      track('report_sent', {});
      onSent();
    },
  );
  const send = () => {
    setMissing(reason === null);
    if (reason === null) return;
    const text = cleaned(details);
    void run({ reason, ...(text !== '' && { details: text }) });
  };
  return (
    <>
      <View style={{ gap: space.m }}>
        <Heading>{t('safety:report.question')}</Heading>
        <Filter<ReportReason>
          vertical
          label={t('safety:report.question')}
          value={reason}
          onChange={(value) => {
            setReason(value);
            setMissing(false);
          }}
          options={REASONS.map((value) => ({ value, label: t(`safety:report.reasons.${value}`) }))}
        />
      </View>
      <TextField
        multiline
        label={t('safety:report.details')}
        help={t('safety:report.detailsHelp')}
        maxLength={DETAILS_MAX}
        value={details}
        onChangeText={setDetails}
      />
      {reason === ReportReason.safety && <Emergency />}
      <Notice you={you}>{t('safety:report.note')}</Notice>
      <OnlineSignpost
        label={t('safety:report.send')}
        busy={busy}
        error={missing ? t('safety:report.required') : error && t(problemMessageKey(error, 'ride'))}
        onPress={send}
      />
    </>
  );
}

/** The app never calls by itself: only this action opens the phone, with the number in it. */
function Emergency() {
  const { t } = useTranslation('safety');
  const { open, failed } = useOpenAddress();
  return (
    <View>
      <AppText variant="strong" accessibilityRole="alert">
        {t('report.emergency')}
      </AppText>
      <LineAction
        role="link"
        label={t('report.call')}
        onPress={() => void open(EMERGENCY, t('report.callFailed'))}
      />
      {failed !== null && <ErrorText>{failed}</ErrorText>}
    </View>
  );
}

function Sent({ bookingId }: { bookingId: string }) {
  const { t } = useTranslation('safety');
  const router = useRouter();
  const { from } = useLocalSearchParams<{ from?: SafetyOrigin }>();
  return (
    <>
      <Message>{t('report.sent')}</Message>
      <TextRow
        label={t('report.alsoBlock')}
        line={false}
        onPress={() => router.replace(toBlock(bookingId, from))}
      />
    </>
  );
}
