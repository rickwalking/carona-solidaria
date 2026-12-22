import fs from 'node:fs';
import path from 'node:path';

import { FONT_LICENSES, OPEN_FONT_LICENSE } from '@/lib/licenses';
import { i18n } from '@/i18n';
import { contrast, DEFAULT_ACCENT, resolveAccent } from '@/ui/theme/accent';
import { FONT_FILES, TEXT_STYLES } from '@/ui/theme/fonts';
import { mapStyle } from '@/ui/theme/map-style';
import { buildTheme, type ColorToken } from '@/ui/theme/theme';
import tokens from '@/ui/tokens.json';

import { readFont } from '../support/ttf';

const root = path.resolve(__dirname, '../..');
const fontsDir = path.join(root, 'assets/fonts');

it('uses the approved tokens', () => {
  const approved = path.join(root, '../_bmad-output/design/tokens.json');
  expect(tokens).toEqual(JSON.parse(fs.readFileSync(approved, 'utf8')));
});

describe('contrast', () => {
  // DESIGN.md section 2, plus the pairs that use the same colours.
  const PAIRS: ['light' | 'dark', ColorToken, ColorToken, number][] = [
    ['light', 'text', 'page', 17.8],
    ['light', 'onAction', 'action', 17.8],
    ['light', 'onOther', 'other', 17.8],
    ['light', 'onHeader', 'header', 11.5],
    ['light', 'text', 'header', 11.5],
    ['light', 'onYou', 'you', 11.5],
    ['light', 'text', 'mapBlock', 14.6],
    ['light', 'text', 'mapRoad', 17.8],
    ['light', 'text', 'mapNature', 12.3],
    ['dark', 'text', 'page', 16.2],
    ['dark', 'onAction', 'action', 16.2],
    ['dark', 'onOther', 'other', 16.2],
    ['dark', 'onHeader', 'header', 16.2],
    ['dark', 'text', 'header', 16.2],
    ['dark', 'onYou', 'you', 11.5],
    ['dark', 'text', 'mapBlock', 13.4],
    ['dark', 'text', 'mapRoad', 9.6],
    ['dark', 'text', 'mapNature', 14.8],
  ];

  it.each(PAIRS)('%s: %s on %s is %f', (scheme, front, back, documented) => {
    const { colors } = buildTheme(scheme);
    const ratio = contrast(colors[front], colors[back]);
    expect(ratio).toBeGreaterThanOrEqual(7);
    expect(Math.abs(ratio - documented)).toBeLessThan(0.06);
  });

  it('covers every colour except the seam, which carries no meaning', () => {
    const used = new Set(PAIRS.flatMap(([, front, back]) => [front, back]));
    const all = Object.keys(tokens.color.light) as ColorToken[];
    expect(all.filter((name) => !used.has(name))).toEqual(['seam']);
  });
});

describe('the church accent', () => {
  const PASSES = ['used', 'lightened', 'darkened'];

  it.each([
    ['#BCD1E4', 'used', '#BCD1E4'],
    ['#F2C230', 'used', '#F2C230'],
    ['#C9B6E4', 'used', '#C9B6E4'],
    ['#1E4E8C', 'lightened', '#73A5EA'],
    ['#B3261E', 'lightened', '#FE7A6A'],
    ['#FFF4C2', 'darkened', '#EEE3B2'],
  ])('%s is %s', (value, result, color) => {
    expect(resolveAccent(value)).toEqual({ result, color });
  });

  it.each(['#00FFFF', '#7F8081', '#000000', '#FFFFFF', '#FFFF00', '#FF0000', '#0000FF'])(
    '%s ends as a surface that carries black text and shows on the page',
    (value) => {
      const { result, color } = resolveAccent(value);
      expect(PASSES).toContain(result);
      expect(contrast(color, '#161616')).toBeGreaterThanOrEqual(7);
      expect(contrast(color, '#FDFDFD')).toBeGreaterThanOrEqual(1.25);
    },
  );

  it.each(['blue', '', '#FFF', '#GGGGGG', 'rgb(1,2,3)', '#BCD1E4FF'])(
    'falls back for %j',
    (value) => {
      expect(resolveAccent(value)).toEqual({ color: DEFAULT_ACCENT, result: 'rejected' });
    },
  );

  it.each([
    ['light', ['header', 'you']],
    ['dark', ['you']],
  ] as const)('changes in %s only %j', (scheme, changed) => {
    const [before, after] = [buildTheme(scheme), buildTheme(scheme, '#F2C230')];
    const names = Object.keys(before.colors) as ColorToken[];
    expect(names.filter((name) => before.colors[name] !== after.colors[name])).toEqual(changed);
  });
});

describe('fonts', () => {
  const files = Object.values(FONT_FILES);

  it('ships the four files and their licences, nothing else', () => {
    expect(fs.readdirSync(fontsDir).sort()).toEqual(
      [
        ...files.map(({ file }) => `${file}.ttf`),
        'OFL-AlegreyaSans.txt',
        'OFL-Piazzolla.txt',
      ].sort(),
    );
  });

  it.each(files)('$file has every character, the figures and its name', ({ file, postScript }) => {
    const { postScriptName, hasGlyph, features } = readFont(path.join(fontsDir, `${file}.ttf`));
    expect(postScriptName).toBe(postScript);
    const letters = 'abcdefghijklmnopqrstuvwxyzáàâãçéêíóôõúü';
    const texts = JSON.stringify(i18n.getDataByLanguage('pt-BR'), null, 0);
    const wanted = new Set(`${letters}${letters.toUpperCase()}0123456789ªº°“”‘’–—…·~${texts}`);
    expect([...wanted].filter((character) => !hasGlyph(character))).toEqual([]);
    expect(hasGlyph('漢')).toBe(false);
    for (const feature of ['lnum', 'tnum']) expect(features.has(feature)).toBe(true);
  });

  it('uses one family per weight and never asks for a weight', () => {
    const names = files.flatMap(({ file, postScript }) => [file, postScript]);
    for (const style of Object.values(TEXT_STYLES)) {
      expect(names).toContain(style.fontFamily);
      expect(style).not.toHaveProperty('fontWeight');
      expect(style.fontVariant).toContain('lining-nums');
      expect(style.fontSize).toBeGreaterThanOrEqual(18);
    }
    expect(TEXT_STYLES.number.fontVariant).toContain('tabular-nums');
  });

  it('shows the licence of each font word for word', () => {
    const shipped = ['OFL-Piazzolla.txt', 'OFL-AlegreyaSans.txt'].map((name) =>
      fs.readFileSync(path.join(fontsDir, name), 'utf8').trim(),
    );
    expect(FONT_LICENSES.map(({ copyright }) => `${copyright}\n\n${OPEN_FONT_LICENSE}`)).toEqual(
      shipped,
    );
  });
});

it('draws the map from the three map colours', () => {
  const style = JSON.stringify(mapStyle(buildTheme('dark')));
  for (const name of ['mapBlock', 'mapRoad', 'mapNature'] as const) {
    expect(style).toContain(tokens.color.dark[name].value);
  }
});
