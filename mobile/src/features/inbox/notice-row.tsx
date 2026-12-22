import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { InboxItemRead } from '@/api/generated/model';
import { formatDate, formatTime, speakDate, speakTime } from '@/lib/format';
import { AppText, Icon, Row } from '@/ui';

const TAG_HEIGHT = 24;

interface NoticeRowProps {
  notice: InboxItemRead;
  text: string;
  line: boolean;
  onPress: () => void;
}

/** Unread: a bold sentence and a small tag, and "Não lido" for a screen reader. */
export function NoticeRow({ notice, text, line, onPress }: NoticeRowProps) {
  const { t } = useTranslation('inbox');
  const unread = notice.read_at === null;
  const at = new Date(notice.created_at);
  return (
    <Row
      seed={notice.id}
      spoken={t(unread ? 'spokenUnread' : 'spoken', {
        text,
        date: speakDate(at),
        time: speakTime(at),
      })}
      line={line}
      onPress={onPress}
    >
      <View style={styles.words}>
        <AppText variant={unread ? 'strong' : 'body'}>{text}</AppText>
        <AppText>{t('when', { date: formatDate(at), time: formatTime(at) })}</AppText>
      </View>
      {unread && <Icon name="tag" height={TAG_HEIGHT} />}
      <Icon name="open" height={32} />
    </Row>
  );
}

const styles = StyleSheet.create({ words: { flex: 1 } });
