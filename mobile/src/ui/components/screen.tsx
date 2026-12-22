import { use, useCallback, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useReduceMotion } from '../hooks/use-accessibility';
import { usePressState } from '../hooks/use-press-state';
import { ScreenMessage, ToTop } from '../hooks/use-screen-message';
import { useTextScale, useTheme } from '../theme/context';
import { CONTENT_MAX, layout, space } from '../theme/theme';
import { HeaderEdge, Rule } from './drawing';
import { FocusFrame } from './focus-frame';
import { Icon } from './icon';
import { ContinueBar } from './notice';
import { AppText, Heading } from './text';

interface HeaderProps {
  title: string;
  /** Every screen that was opened from a tab has it. */
  onBack?: (() => void) | undefined;
  onMore?: () => void;
  /** Drawn at the size it is given: 72 with large text, not at all with the largest. */
  figure?: (size: number) => ReactNode;
  figureSize?: number;
  children?: ReactNode;
  /** Under the title and the figure, over the whole width. */
  below?: ReactNode;
}

const SMALL_FIGURE = 72;
const NO_FIGURE_ABOVE = 1.75;
/** This much of the last part has to show before the continue bar goes away. */
const ENDING_SEEN = 96;

/** The one field at the top that says where you are. */
export function Header({
  title,
  onBack,
  onMore,
  figure,
  figureSize = 120,
  children,
  below,
}: HeaderProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  const { scale, stacked } = useTextScale();
  const size = stacked ? Math.min(SMALL_FIGURE, figureSize) : figureSize;
  return (
    <View style={[styles.header, { backgroundColor: colors.header, paddingTop: top + space.s }]}>
      {(onBack || onMore) && (
        <View style={styles.bar}>
          {onBack && <BarButton label={t('back')} icon="back" showLabel onPress={onBack} />}
          <View style={styles.grow} />
          {onMore && <BarButton label={t('more')} icon="more" onPress={onMore} />}
        </View>
      )}
      <View style={styles.headerRow}>
        <View style={styles.grow}>
          <Heading variant="title" color="onHeader">
            {title}
          </Heading>
          {children}
        </View>
        {figure && scale <= NO_FIGURE_ABOVE && figure(size)}
      </View>
      {below}
      <HeaderEdge seed={title} />
    </View>
  );
}

interface BarButtonProps {
  label: string;
  icon: 'back' | 'more';
  showLabel?: boolean;
  onPress: () => void;
}

function BarButton({ label, icon, showLabel = false, onPress }: BarButtonProps) {
  const { pressed, focused, handlers } = usePressState();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.barButton}
    >
      {focused && <FocusFrame />}
      <Icon name={icon} color="onHeader" />
      {showLabel && (
        <AppText variant="strong" color="onHeader">
          {label}
        </AppText>
      )}
      {pressed && <Rule seed={label} thickness={5} color="onHeader" style={styles.barLine} />}
    </Pressable>
  );
}

interface ScreenProps extends HeaderProps {
  /** Under the header, above the content: the offline message. */
  message?: ReactNode;
  content?: ReactNode;
  /**
   * The last part of a long form. Until it is on screen, a bar at the bottom names it and
   * scrolls there.
   */
  ending?: { label: string; content: ReactNode };
  /** Pull to refresh, on screens that show data. */
  refreshControl?: ScrollViewProps['refreshControl'];
  /** The end of a list that has more is near. It is called again while it stays near. */
  onEndNear?: () => void;
}

/** In screens: early enough that the next rows are there when the reader arrives. */
const NEAR_END = 1;

const isEndNear = ({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent) =>
  contentSize.height - contentOffset.y - layoutMeasurement.height <
  NEAR_END * layoutMeasurement.height;

/** Header plus scrolling content on the page colour. Phones and a centred column on tablets. */
export function Screen({
  message,
  content,
  ending,
  refreshControl,
  onEndNear,
  ...header
}: ScreenProps) {
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const passing = use(ScreenMessage);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const [endingY, setEndingY] = useState<number | null>(null);
  const [height, setHeight] = useState(0);
  const [offset, setOffset] = useState(0);
  const isBelow = endingY !== null && height > 0 && endingY + ENDING_SEEN > offset + height;
  return (
    <View style={[styles.screen, { backgroundColor: colors.page }]}>
      <ScrollView
        ref={scroll}
        {...(refreshControl && { refreshControl })}
        {...(ending && {
          onLayout: ({ nativeEvent }: LayoutChangeEvent) => setHeight(nativeEvent.layout.height),
        })}
        {...((ending ?? onEndNear) && {
          scrollEventThrottle: ending ? 32 : 200,
          onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
            if (ending) setOffset(nativeEvent.contentOffset.y);
            if (onEndNear && isEndNear(nativeEvent)) onEndNear();
          },
        })}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: bottom + space.xl }}
      >
        <Header {...header} />
        <View style={styles.content}>
          <ToTop value={toTop}>{passing}</ToTop>
          {message}
          {content}
        </View>
        {ending && (
          <View
            style={styles.content}
            onLayout={({ nativeEvent }) => setEndingY(nativeEvent.layout.y)}
          >
            {ending.content}
          </View>
        )}
      </ScrollView>
      {ending && (
        <ContinueBar
          label={ending.label}
          visible={isBelow}
          bottomInset={bottom}
          onPress={() => scroll.current?.scrollTo({ y: endingY ?? 0, animated: !reduceMotion })}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { paddingHorizontal: layout.screenMargin, paddingBottom: space.l, zIndex: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  bar: { flexDirection: 'row', minHeight: layout.touchMin, alignItems: 'center' },
  barButton: {
    minHeight: layout.touchMin,
    minWidth: layout.touchMin,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
  },
  barLine: { position: 'absolute', left: 0, right: 0, bottom: 4 },
  grow: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: space.xl,
    gap: space.l,
    width: '100%',
    maxWidth: CONTENT_MAX,
    alignSelf: 'center',
  },
});
