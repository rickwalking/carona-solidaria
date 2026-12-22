import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Heading, space } from '@/ui';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Heading>{title}</Heading>
      {children}
    </View>
  );
}

/** Small things side by side. */
export function Shelf({ children }: { children: ReactNode }) {
  return <View style={styles.shelf}>{children}</View>;
}

const styles = StyleSheet.create({
  section: { gap: space.l },
  shelf: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: space.l },
});
