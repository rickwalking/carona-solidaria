import path from 'node:path';

import { render, screen } from '@testing-library/react-native';

import { GalleryScreen } from '@/features/gallery';
import { figureRoom } from '@/features/rides/next-ride';
import { i18n } from '@/i18n';
import { AppleButton } from '@/ui/components/apple-button';
import { GoogleButton } from '@/ui/components/google-button';
import { armsFit } from '@/ui/components/signpost';
import { tabLayout } from '@/ui/components/tab-bar';
import tokens from '@/ui/tokens.json';

import { readFont } from '../support/ttf';
import { loadUiFirst, renderUi, setFontScale, TAB_LABEL_SCALE, wrapUi } from '../support/ui';

loadUiFirst(() => renderUi(<GalleryScreen />));

// The test renderer does not measure text, so words are measured in the font files.
const font = (file: string) =>
  readFont(path.resolve(__dirname, '../../assets/fonts', `${file}.ttf`));
const head = font('Piazzolla-ExtraBold');
const bold = font('AlegreyaSans-ExtraBold');

const WIDTHS = [320, 360, 390, 412, 430, 600, 834];
const SCALES = [1, 1.15, 1.3, 1.5, 1.75, 2];
const SCREENS = WIDTHS.flatMap((width) => SCALES.map((scale) => [width, scale] as const));
const words = (labels: readonly string[]) => labels.flatMap((label) => label.split(' '));

const ARMS = ['Preciso de carona', 'Ofereço carona'];
const TABS = (['events:tab', 'rides:tab', 'inbox:tab', 'profile:tab'] as const).map((key) =>
  i18n.t(key),
);

const headWidth = (word: string, scale: number) => {
  const { size, tracking } = tokens.type.head;
  return head.widthOf(word, size, tracking * size) * scale;
};

it.each(SCREENS)('never breaks a word of the crossroads at %i dp and text %f', (width, scale) => {
  const column = Math.min(width, 560) - 40;
  const inArm = (armsFit(ARMS, width, scale) ? (column - 8) / 2 : column) - 56;
  for (const word of words(ARMS)) expect(headWidth(word, scale)).toBeLessThanOrEqual(inArm);
});

const NEXT_RIDE = [
  ...(['event.status.accepted', 'event.status.pending', 'next.request'] as const).map((key) =>
    i18n.t(`rides:${key}`),
  ),
  i18n.t('rides:event.mine.invitation', { name: 'Maximiliano' }),
];

it.each(SCREENS)('never breaks a word of the next ride at %i dp and text %f', (width, scale) => {
  for (const text of NEXT_RIDE) {
    const figure = Math.min(144, figureRoom([text], width, scale));
    const column = width - 40 - (figure > 0 ? 12 + figure : 0);
    for (const word of words([text])) {
      expect(headWidth(word, scale)).toBeLessThanOrEqual(column);
    }
  }
});

it('keeps the figure of the next ride in full size on a usual phone', () => {
  expect(figureRoom(NEXT_RIDE, 390, 1)).toBeGreaterThanOrEqual(144);
});

it('keeps the crossroads side by side on a usual phone', () => {
  expect(armsFit(ARMS, 390, 1)).toBe(true);
  expect(armsFit(ARMS, 360, 1)).toBe(true);
});

it.each(SCREENS)('never breaks a word of the tab bar at %i dp and text %f', (width, scale) => {
  const { even, scaleLimit } = tabLayout(TABS, width, scale);
  const size = tokens.type.strong.size * Math.min(scale, scaleLimit);
  const widthOf = (text: string) => bold.widthOf(text, size);
  if (even) {
    for (const word of words(TABS)) expect(widthOf(word)).toBeLessThanOrEqual(width / 4 - 4);
  } else {
    const all = TABS.reduce((sum, label) => sum + widthOf(label) + 12, 0);
    expect(all).toBeLessThanOrEqual(width);
  }
  expect(scaleLimit).toBeGreaterThanOrEqual(TAB_LABEL_SCALE);
});

// Google's sizes are fixed: 312 dp is wider than the column of the narrowest phones.
it.each([
  [320, 0, 230],
  [390, 1, 312],
])('chooses buttons that fit a %i dp screen, both as wide', async (width, google, apple) => {
  setFontScale(1, width);
  await render(
    wrapUi(
      <>
        <GoogleButton onPress={() => undefined} />
        <AppleButton onPress={() => undefined} />
      </>,
    ),
  );
  expect(screen.getByTestId(`size ${google}`)).toBeOnTheScreen();
  expect(screen.getByTestId(`size ${apple}`)).toBeOnTheScreen();
});
