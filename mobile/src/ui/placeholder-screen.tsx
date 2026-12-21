import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, useColorScheme } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

interface PlaceholderScreenProps {
  title: string;
  body?: string | undefined;
  notice?: string | undefined;
  children?: ReactNode;
}

/** Stands in for every screen until the design system lands (CS-014). */
export function PlaceholderScreen({ title, body, notice, children }: PlaceholderScreenProps) {
  const palette = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: palette.bg }]}>
      <ScrollView contentContainerStyle={styles.content}>
        {notice !== undefined && (
          <Text accessibilityRole="alert" style={[styles.body, { color: palette.ink }]}>
            {notice}
          </Text>
        )}
        <Text accessibilityRole="header" style={[styles.title, { color: palette.ink }]}>
          {title}
        </Text>
        {body !== undefined && <Text style={[styles.body, { color: palette.ink }]}>{body}</Text>}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

const LIGHT = { bg: '#FAF6F1', ink: '#28201A' };
const DARK = { bg: '#16120E', ink: '#F0ECE6' };

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, padding: 24, gap: 16 },
  title: { fontSize: 28, fontWeight: '700' },
  body: { fontSize: 17, lineHeight: 26 },
});
