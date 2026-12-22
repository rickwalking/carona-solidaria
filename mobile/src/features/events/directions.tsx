import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import type { VenuePoint } from '@/api/generated/model';
import type { Point } from '@/lib/location';
import { useOnline } from '@/lib/query/online';
import type { CachedEvent } from '@/lib/query/persistence';
import { AppText, ErrorText, LineAction, space, useTextScale } from '@/ui';

/** The maps app opens these addresses itself; without one the browser does. */
export const directionsUrl = ({ lat, lng }: Point) =>
  Platform.OS === 'ios'
    ? `https://maps.apple.com/?daddr=${lat},${lng}`
    : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

interface VenueProps {
  event: CachedEvent;
  /** The event could not be loaded again, so its position will not come. */
  unreachable: boolean;
}

/** The place, and the way there. An event kept on the device has no position (ADR-0012). */
export function Venue({ event, unreachable }: VenueProps) {
  const { t } = useTranslation('events');
  const { stacked } = useTextScale();
  const online = useOnline();
  const [failed, setFailed] = useState(false);
  const { venue_name: name, venue_point: point } = event;
  const open = async (to: VenuePoint) => {
    setFailed(false);
    await Linking.openURL(directionsUrl(to)).catch(() => setFailed(true));
  };
  return (
    <View>
      <View style={!stacked && styles.beside}>
        <AppText style={!stacked && styles.name}>{name}</AppText>
        {point && online && (
          <LineAction role="link" label={t('directions.open')} onPress={() => void open(point)} />
        )}
      </View>
      {failed && online && <ErrorText>{t('directions.failed')}</ErrorText>}
      {(!online || (!point && unreachable)) && <AppText>{t('offline.directions')}</AppText>}
    </View>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  name: { flex: 1 },
});
