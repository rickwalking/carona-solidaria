import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { usePressState } from '../hooks/use-press-state';
import { useTextScale, useTheme } from '../theme/context';
import { ICON_MAX_SCALE, layout, space } from '../theme/theme';
import { Car } from './car';
import { CutSurface, Rule } from './drawing';
import { EventFigure, HalfFigure } from './figures';
import { FocusFrame } from './focus-frame';
import { Icon } from './icon';
import { AppText } from './text';

/** Without the bottom inset. */
const ITEMS_HEIGHT = 64;
const FIGURE = 28;
const MAX_BADGE = 9;

export interface TabItem {
  key: string;
  label: string;
  figure: 'events' | 'rides' | 'inbox' | 'profile';
  /** A number shows in a tag; 0 or less shows nothing, `'mark'` a tag without a number. */
  badge?: number | 'mark';
  /** What the badge means, in words: "2 para responder". */
  badgeLabel?: string;
}

/** Average advance of the bold text font per letter at 100%, a little on the safe side. */
const LETTER_WIDTH = 8.5;
const TAB_PADDING = 2;

/**
 * Normally a tab is as wide as its label. When the four do not fit, all get the same width, or
 * the longest label would take it from the short ones and break them; if a word still does not
 * fit, the labels stop growing earlier.
 */
export function tabLayout(labels: readonly string[], screenWidth: number, scale: number) {
  const limit = Math.min(scale, ICON_MAX_SCALE);
  const letters = labels.join('').length;
  const natural = letters * LETTER_WIDTH * limit + labels.length * 2 * (TAB_PADDING + space.xs);
  if (natural <= screenWidth) return { even: false, scaleLimit: ICON_MAX_SCALE };
  const longest = Math.max(...labels.flatMap((label) => label.split(' ')).map((w) => w.length));
  const room = screenWidth / labels.length - 2 * TAB_PADDING;
  return { even: true, scaleLimit: Math.min(ICON_MAX_SCALE, room / (longest * LETTER_WIDTH)) };
}

interface TabBarProps {
  items: readonly TabItem[];
  selected: string;
  onSelect: (key: string) => void;
  /** Your own tile number, for Perfil. */
  you: number | null;
  bottomInset?: number;
}

/** Only on the four root screens. */
export function TabBar({ items, selected, onSelect, you, bottomInset = 0 }: TabBarProps) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const { even, scaleLimit } = tabLayout(
    items.map(({ label }) => label),
    width,
    fontScale,
  );
  return (
    <View style={{ backgroundColor: colors.page, paddingBottom: bottomInset }}>
      <Rule seed="tabs" thickness={3} />
      <View accessibilityRole="tablist" style={styles.items}>
        {items.map((item) => (
          <Tab
            key={item.key}
            item={item}
            you={you}
            even={even}
            scaleLimit={scaleLimit}
            selected={item.key === selected}
            onPress={() => onSelect(item.key)}
          />
        ))}
      </View>
    </View>
  );
}

interface TabProps {
  even: boolean;
  scaleLimit: number;
  item: TabItem;
  you: number | null;
  selected: boolean;
  onPress: () => void;
}

function Tab({ item, you, even, scaleLimit, selected, onPress }: TabProps) {
  const { pressed, focused, handlers } = usePressState();
  const { label, badge, badgeLabel } = item;
  const hasBadge = badge === 'mark' || (badge ?? 0) > 0;
  return (
    <Pressable
      {...handlers}
      accessibilityRole="tab"
      accessibilityLabel={hasBadge && badgeLabel !== undefined ? `${label}, ${badgeLabel}` : label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.tab, even && styles.even]}
    >
      {selected && <CutSurface shape="block" seed={label} color="you" />}
      {(selected || pressed) && (
        <Rule seed={label} thickness={layout.lineAction} style={styles.lineAbove} />
      )}
      {focused && <FocusFrame />}
      <View style={styles.figure}>
        <TabFigure item={item} selected={selected} you={you} />
        {hasBadge && item.figure !== 'inbox' && <Tag value={badge} selected={selected} />}
      </View>
      <AppText
        variant={selected ? 'strong' : 'body'}
        color={selected ? 'onYou' : 'text'}
        scaleLimit={scaleLimit}
        style={styles.label}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

function TabFigure({
  item,
  selected,
  you,
}: {
  item: TabItem;
  selected: boolean;
  you: number | null;
}) {
  switch (item.figure) {
    case 'events':
      return <EventFigure kind="culto" size={FIGURE} on={selected ? 'you' : 'page'} />;
    case 'rides':
      return (
        <Car
          decorative
          onYou={selected}
          driver={item.label}
          direction="to_event"
          offered={4}
          length={FIGURE}
        />
      );
    case 'inbox':
      return <Tag value={item.badge ?? 0} selected={selected} />;
    case 'profile':
      return <HalfFigure tile={you} side="left" radius={FIGURE / 2} />;
  }
}

/** The cut tag of a notice, with a number when there is one. */
function Tag({ value, selected }: { value: number | 'mark' | undefined; selected: boolean }) {
  const { iconScale } = useTextScale();
  const ink = selected ? 'onYou' : 'text';
  const paper = selected ? 'you' : 'page';
  const text =
    typeof value === 'number' && value > 0 ? (value > MAX_BADGE ? `${MAX_BADGE}+` : value) : null;
  return (
    <View style={{ width: 26 * iconScale, height: FIGURE * iconScale }}>
      <Icon name="tag" color={ink} height={FIGURE} />
      {text !== null && (
        <View style={styles.tagText}>
          <AppText variant="strong" color={paper} scaleLimit={ICON_MAX_SCALE}>
            {text}
          </AppText>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  items: { flexDirection: 'row', justifyContent: 'space-between' },
  tab: {
    minHeight: ITEMS_HEIGHT,
    flexGrow: 1,
    flexShrink: 1,
    alignItems: 'center',
    paddingTop: space.s,
    paddingBottom: space.xs,
    paddingHorizontal: TAB_PADDING + space.xs,
    marginTop: space.xs,
  },
  even: { flexBasis: 0, paddingHorizontal: TAB_PADDING },
  figure: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: FIGURE },
  label: { textAlign: 'center' },
  lineAbove: { position: 'absolute', left: 0, right: 0, top: -2 },
  tagText: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 6,
  },
});
