import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  AppMark,
  AppText,
  Car,
  EventFigure,
  HalfFigure,
  LineAction,
  Pair,
  space,
  useTheme,
  type PairSituation,
} from '@/ui';

import { Section, Shelf } from './section';

export const YOU = 66;
export const OTHER = 79;
const TILES = [66, 79, 105, 0, 24, 48, 72, 96, 120, 144, 167];
const VARIANTS = ['number', 'title', 'head', 'strong', 'body'] as const;
const SITUATIONS: readonly PairSituation[] = [
  'asked',
  'invited',
  'about_to_confirm',
  'confirmed',
  'finished',
  'cancelled',
];

export function DrawingSections() {
  const { t } = useTranslation('gallery');
  const { colors } = useTheme();
  const [joined, setJoined] = useState(false);
  const [seats, setSeats] = useState(1);
  const paulo = t('names.paulo');
  return (
    <>
      <Section title={t('sections.colors')}>
        <Shelf>
          {Object.entries(colors).map(([name, color]) => (
            <View key={name}>
              <View
                style={{
                  width: 96,
                  height: 48,
                  backgroundColor: color,
                  borderColor: colors.text,
                  borderWidth: 1.5,
                }}
              />
              <AppText>{name}</AppText>
            </View>
          ))}
        </Shelf>
      </Section>
      <Section title={t('sections.type')}>
        {VARIANTS.map((variant) => (
          <AppText key={variant} variant={variant}>
            {t('event.prayer')}
          </AppText>
        ))}
      </Section>
      <Section title={t('sections.tiles')}>
        <Shelf>
          <HalfFigure tile={YOU} side="left" radius={64} />
          <HalfFigure tile={null} side="right" radius={44} />
          {TILES.map((tile) => (
            <HalfFigure key={tile} tile={tile} side="right" radius={44} />
          ))}
        </Shelf>
      </Section>
      <Section title={t('sections.events')}>
        <Shelf>
          <EventFigure kind="culto" size={64} />
          <EventFigure kind="oracao" size={64} />
          <EventFigure kind="oracao" size={64} on="you" />
          <EventFigure kind="culto" size={64} on="header" />
          <EventFigure kind="culto" size={64} on="map" />
          <AppMark size={120} />
        </Shelf>
      </Section>
      <Section title={t('sections.pair')}>
        <Shelf>
          {SITUATIONS.map((situation) => (
            <View key={situation} style={{ gap: space.s }}>
              <Pair situation={situation} you={YOU} other={OTHER} name={paulo} radius={44} />
              <AppText variant="strong">{t(`pair.${situation}`)}</AppText>
            </View>
          ))}
        </Shelf>
        <Pair
          situation={joined ? 'confirmed' : 'about_to_confirm'}
          you={YOU}
          other={OTHER}
          name={paulo}
          radius={64}
        />
        <LineAction label={t('pair.toggle')} onPress={() => setJoined(!joined)} />
      </Section>
      <Section title={t('sections.car')}>
        <Shelf>
          <Car direction="to_event" offered={4} taken={1} driver={paulo} length={144} />
          <Car direction="from_event" offered={3} taken={3} driver={paulo} length={144} />
          <Car direction="round_trip" offered={4} taken={2} yours={1} driver={paulo} length={144} />
          <Car direction="to_event" offered={2} taken={1} driver={null} length={144} />
          <Car direction="round_trip" offered={4} taken={seats} driver={null} length={144} />
          <Car direction="to_event" offered={6} taken={2} driver={paulo} length={144} />
        </Shelf>
        <LineAction label={t('carToggle')} onPress={() => setSeats((seats + 1) % 5)} />
      </Section>
    </>
  );
}
