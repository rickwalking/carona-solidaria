import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { resolveSession } from '@/lib/session/boot';
import { useSessionStore } from '@/lib/session/store';
import {
  AppText,
  DevotionalText,
  HalfFigure,
  HeaderEdge,
  Heading,
  layout,
  space,
  tileOfMember,
  useTextScale,
  useTheme,
} from '@/ui';

import { AccountActions } from './account-actions';
import { AccountMessages } from './account-messages';

const RADIUS = 97;
const SMALL_RADIUS = 36;
const NO_FIGURE_ABOVE = 1.75;

/** S-20. An approval arrives when the member comes back to the app, or pulls to refresh. */
export function AwaitingApprovalScreen() {
  const { t } = useTranslation('account');
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const devotional = useConfigStore((state) => devotionalFor(state.config, 'confirmation'));
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void resolveSession().finally(() => setRefreshing(false));
  };
  return (
    <ScrollView
      style={{ backgroundColor: colors.page }}
      contentContainerStyle={{ paddingBottom: bottom + space.l }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
    >
      <WaitingFigure />
      <View style={styles.content}>
        <AccountMessages />
        <View>
          <Heading variant="title">{t('awaitingApproval.title')}</Heading>
          <AppText>{t('awaitingApproval.body')}</AppText>
        </View>
        {devotional && (
          <DevotionalText text={devotional.text} reference={devotional.reference ?? null} />
        )}
        <AccountActions deleteLabel={t('delete.registration')} />
      </View>
    </ScrollView>
  );
}

/** Your half, on your colour, next to the place of the half that is still missing. */
function WaitingFigure() {
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  const { scale, stacked } = useTextScale();
  const memberId = useSessionStore((state) => state.memberId);
  const radius = stacked ? SMALL_RADIUS : RADIUS;
  return (
    <View>
      <View style={{ height: top + space.s, backgroundColor: colors.header }} />
      {scale <= NO_FIGURE_ABOVE && (
        <View style={styles.figure}>
          <View style={[styles.yours, { backgroundColor: colors.you }]}>
            <HalfFigure
              tile={memberId === null ? null : tileOfMember(memberId)}
              side="left"
              radius={radius}
            />
            <HeaderEdge seed="waiting" color="you" />
          </View>
          <View style={styles.missing}>
            <HalfFigure tile={null} side="right" radius={radius} />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  figure: { flexDirection: 'row' },
  yours: { flex: 1, alignItems: 'flex-end', paddingBottom: space.m, zIndex: 1 },
  missing: { flex: 1, paddingLeft: space.s },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: space.xl,
    gap: space.xl,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
});
