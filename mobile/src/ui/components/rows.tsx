import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Path } from 'react-native-svg';

import {
  formatDay,
  formatTime,
  formatWeekday,
  speakDate,
  speakTime,
  weekdayIndex,
} from '@/lib/format';

import { WEEK_HEIGHT, WEEK_WIDTH, weekPath } from '../draw/icons';
import type { EventFigureKind } from '../draw/tile';
import { usePressState } from '../hooks/use-press-state';
import { departureText, distanceText, speakRide, type RideFacts } from '../speech';
import { useTextScale, useTheme } from '../theme/context';
import { layout, space } from '../theme/theme';
import { Car } from './car';
import { Drawing, Rule } from './drawing';
import { EventFigure } from './figures';
import { FocusFrame } from './focus-frame';
import { DirectionIcon, Icon } from './icon';
import { AppText } from './text';

const PRESSED_LINE = 5;
/** A car beside the text needs this much left for the text; after that it goes below. */
const MIN_TEXT_WIDTH = 200;

export interface RowAction {
  name: string;
  label: string;
  onPress: () => void;
}

interface RowProps {
  /** The whole row as one sentence. */
  spoken: string;
  /** Without it the row is plain text: nothing opens. */
  onPress?: (() => void) | undefined;
  /** The secondary actions of the row, offered to a screen reader on the row itself. */
  actions?: readonly RowAction[];
  /** A cut line below. Rows of a list have one, the last one does not. */
  line?: boolean;
  seed: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** One row, one touch target, one element for a screen reader. */
export function Row({
  spoken,
  onPress,
  actions = [],
  line = true,
  seed,
  children,
  style,
}: RowProps) {
  const { pressed, focused, handlers } = usePressState();
  const accessibilityActions: AccessibilityActionInfo[] = actions.map(({ name, label }) => ({
    name,
    label,
  }));
  const spokenProps = {
    accessible: true,
    accessibilityLabel: spoken,
    accessibilityActions,
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
      actions.find(({ name }) => name === nativeEvent.actionName)?.onPress(),
    style,
  };
  const content = (
    <>
      <View style={styles.row}>{children}</View>
      <View style={styles.line}>
        {(line || pressed) && (
          <Rule seed={seed} thickness={pressed ? PRESSED_LINE : layout.lineThin} />
        )}
      </View>
    </>
  );
  // Not a disabled button: that would be read out as unavailable and lose the actions.
  if (!onPress) return <View {...spokenProps}>{content}</View>;
  return (
    <Pressable {...handlers} {...spokenProps} accessibilityRole="button" onPress={onPress}>
      {focused && <FocusFrame />}
      {content}
    </Pressable>
  );
}

/** A row with words only: a setting, a page, a contact. */
export function TextRow({
  label,
  detail,
  tag = false,
  onPress,
  line,
}: {
  label: string;
  detail?: string | undefined;
  /** The cut tag of a notice: something here waits for the member. `detail` says what. */
  tag?: boolean;
  onPress?: () => void;
  line?: boolean;
}) {
  return (
    <Row
      spoken={[label, detail].filter(Boolean).join(', ')}
      onPress={onPress}
      seed={label}
      {...(line !== undefined && { line })}
    >
      <View style={styles.words}>
        <AppText variant="strong">{label}</AppText>
        {detail !== undefined && <AppText>{detail}</AppText>}
      </View>
      {tag && <Icon name="tag" height={28} />}
      {onPress && <Icon name="open" height={32} />}
    </Row>
  );
}

/** The day of the month over the seven strokes of its week. */
export function DateBlock({ date }: { date: Date }) {
  const { colors } = useTheme();
  return (
    <View style={styles.date}>
      <AppText variant="number">{formatDay(date)}</AppText>
      <Drawing width={WEEK_WIDTH} height={WEEK_HEIGHT}>
        <Path d={weekPath(weekdayIndex(date))} fill={colors.text} />
      </Drawing>
    </View>
  );
}

export interface EventRowProps {
  title: string;
  startsAt: Date;
  venue: string;
  figure: EventFigureKind;
  /** My part in it, if any. It turns the figure blue. */
  involvement?: 'rider' | 'driver' | null;
  onPress: () => void;
  line?: boolean;
}

export function EventRow({
  title,
  startsAt,
  venue,
  figure,
  involvement = null,
  onPress,
  line = false,
}: EventRowProps) {
  const { t } = useTranslation('ui');
  const { stacked } = useTextScale();
  const mine =
    involvement === null ? null : t(involvement === 'rider' ? 'event.youRide' : 'event.youDrive');
  const facts = [title, speakDate(startsAt), speakTime(startsAt), venue].join(', ');
  const when = [formatWeekday(startsAt), formatTime(startsAt)];
  const words = (
    <View style={styles.words}>
      <AppText variant="strong">{title}</AppText>
      {stacked ? (
        <>
          <AppText>{when.join(SEPARATOR)}</AppText>
          <AppText>{venue}</AppText>
        </>
      ) : (
        <AppText>{[...when, venue].join(SEPARATOR)}</AppText>
      )}
      {mine !== null && <AppText variant="strong">{mine}</AppText>}
    </View>
  );
  return (
    <Row
      spoken={mine === null ? `${facts}.` : `${facts}. ${mine}.`}
      onPress={onPress}
      line={line}
      seed={title}
    >
      {stacked ? (
        <View style={styles.words}>
          <DateBlock date={startsAt} />
          {words}
        </View>
      ) : (
        <>
          <DateBlock date={startsAt} />
          {words}
        </>
      )}
      <EventFigure kind={figure} size={44} on={mine === null ? 'page' : 'you'} />
      <Icon name="open" height={32} />
    </Row>
  );
}

const SEPARATOR = ' · ';

export interface RideRowProps extends RideFacts {
  /** Seats offered in total, when known. Without it the car shows only the free ones. */
  offeredSeats?: number;
  onPress?: () => void;
  actions?: readonly RowAction[];
  line?: boolean;
}

/** An offered ride: the name leads, then when and how many. The car repeats both. */
export function RideRow({ offeredSeats, onPress, actions, line, ...ride }: RideRowProps) {
  const { t } = useTranslation('ui');
  const { width } = useWindowDimensions();
  const { stacked, iconScale } = useTextScale();
  const { name, direction, departure, freeSeats, distanceKm } = ride;
  const full = freeSeats <= 0;
  const offered = Math.max(offeredSeats ?? freeSeats, freeSeats, 1);
  const when = departureText(t, departure);
  const seats = t('ride.seats', { count: Math.max(0, freeSeats) });
  const distance = distanceKm == null ? null : distanceText(t, distanceKm);
  const route = t(`direction.${direction}`);

  const carWidth = (140 * CAR_LENGTH) / 194;
  const tipWidth = 15 * iconScale;
  const beside =
    width - 2 * layout.screenMargin - carWidth - tipWidth - 2 * space.s >= MIN_TEXT_WIDTH;
  const car = (
    <Car
      decorative
      aligned
      driver={name}
      direction={direction}
      offered={offered}
      taken={offered - Math.max(0, freeSeats)}
      length={CAR_LENGTH}
    />
  );
  return (
    <Row
      spoken={speakRide(t, { ...ride, freeSeats: Math.max(0, freeSeats) })}
      onPress={full ? undefined : onPress}
      seed={name}
      {...(actions && { actions })}
      {...(line !== undefined && { line })}
    >
      <View style={styles.words}>
        <AppText variant="head">{name}</AppText>
        {stacked ? (
          <>
            <AppText variant="strong">{when}</AppText>
            <AppText variant="strong">{seats}</AppText>
          </>
        ) : (
          <AppText variant="strong">{[when, seats].join(SEPARATOR)}</AppText>
        )}
        <View style={styles.route}>
          <DirectionIcon direction={direction} />
          <AppText style={styles.words}>
            {distance === null ? route : [route, distance].join(SEPARATOR)}
          </AppText>
        </View>
        {!beside && car}
      </View>
      {beside && car}
      {!full && onPress && <Icon name="open" />}
    </Row>
  );
}

const CAR_LENGTH = 72;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    minHeight: layout.touchMin,
    paddingVertical: space.s,
  },
  line: { height: PRESSED_LINE, justifyContent: 'flex-end' },
  words: { flex: 1 },
  date: { minWidth: 60 },
  route: { flexDirection: 'row', alignItems: 'center', gap: space.s },
});
