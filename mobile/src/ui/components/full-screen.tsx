import { createContext, useContext, type ReactNode } from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useReduceMotion } from '../hooks/use-accessibility';
import { useTheme } from '../theme/context';
import { layout, space } from '../theme/theme';
import { Header } from './screen';

interface FullScreenProps {
  title: string;
  /** "Voltar", and the back button or gesture of the phone. */
  onBack: () => void;
  /** Fills the space between the header and the rest: a map. */
  map?: ReactNode;
  children: ReactNode;
}

const InOverlay = createContext(false);

/**
 * Holds several full screens that follow each other. An iPhone shows no new one while the last
 * one still slides away, so they have to change inside the same overlay.
 */
export function Overlay({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  const animation = useReduceMotion() ? 'none' : 'slide';
  return (
    <Modal
      visible
      animationType={animation}
      onRequestClose={onBack}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <InOverlay value>{children}</InOverlay>
    </Modal>
  );
}

/**
 * Over the screen that opened it, which keeps what was typed: a map, or the reason for a
 * question of the phone. What is chosen here never travels through a route.
 */
export function FullScreen({ title, onBack, map, children }: FullScreenProps) {
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const page = (
    <View style={[styles.screen, { backgroundColor: colors.page }]}>
      <Header title={title} onBack={onBack} />
      {map !== undefined && <View style={styles.map}>{map}</View>}
      <ScrollView
        style={map === undefined ? styles.map : styles.below}
        contentContainerStyle={[styles.content, { paddingBottom: bottom + space.l }]}
      >
        {children}
      </ScrollView>
    </View>
  );
  return useContext(InOverlay) ? page : <Overlay onBack={onBack}>{page}</Overlay>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  map: { flex: 1 },
  /** With large text the words scroll, so that half of the screen stays for the map. */
  below: { flexGrow: 0, maxHeight: '50%' },
  content: { paddingHorizontal: layout.screenMargin, paddingTop: space.l, gap: space.l },
});
