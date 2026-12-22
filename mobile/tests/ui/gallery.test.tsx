import fs from 'node:fs';
import path from 'node:path';

import { act, screen, userEvent } from '@testing-library/react-native';

import { GalleryScreen } from '@/features/gallery';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';
import tokens from '@/ui/tokens.json';

import { cutTexts, layOut, loadUiFirst, nodesOf, renderUi, smallTargets } from '../support/ui';

const PARTS =
  'DateBlock DevotionalText DirectionIcon Drawing ErrorText HeaderEdge Icon NamePlate Row Rule'
    .split(' ')
    .sort();

loadUiFirst(() => renderUi(<GalleryScreen />));

// The gallery shows every component in every state, so rules for all of them are checked on it.
describe.each([
  [1, 390],
  [1.5, 390],
  [2, 390],
  [2, 320],
])('every component at text size %f on a %i dp screen', (fontScale, width) => {
  it('never cuts text, and stays easy to touch', async () => {
    const view = await renderUi(<GalleryScreen />, { fontScale, width });
    // The loading text comes late on purpose.
    await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(screen.getByText('Carregando eventos')).toBeOnTheScreen();
    await layOut(view, width - 40);
    const tree = view.toJSON();
    expect(cutTexts(tree, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree)).toEqual([]);
  });
});

it('shows every component there is', () => {
  const read = (file: string) =>
    fs.readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
  const folder = 'features/gallery';
  const gallery = fs
    .readdirSync(path.resolve(__dirname, '../../src', folder))
    .map((file) => read(`${folder}/${file}`))
    .join('\n');
  const exported = [...read('ui/index.ts').matchAll(/export \{([^}]*)\} from '\.\/components/g)]
    .flatMap(([, names = '']) => names.split(','))
    .map((name) => name.trim())
    .filter((name) => /^[A-Z]/.test(name));
  expect(exported.length).toBeGreaterThan(30);
  const missing = exported.filter((name) => !new RegExp(`<${name}[\\s<>]`).test(gallery));
  // Parts that are only ever seen inside another component.
  expect(missing.sort()).toEqual(PARTS);
});

it('gives every control a name, and draws nothing a screen reader would stop at', async () => {
  const view = await renderUi(<GalleryScreen />);
  await layOut(view);
  const nodes = nodesOf(view.toJSON());
  const roles = ['button', 'link', 'tab', 'radio', 'checkbox', 'adjustable', 'image'];
  const named = nodes.filter(({ props }) => roles.includes(String(props.accessibilityRole)));
  expect(named.length).toBeGreaterThan(40);
  for (const { props } of named) {
    expect(props.accessibilityLabel).toMatch(/\w/);
    expect(props.accessibilityLabel).not.toMatch(/~|undefined|null|\{\{/);
  }
  const drawings = nodes.filter(({ type }) => type === 'RNSVGSvgView');
  expect(drawings.length).toBeGreaterThan(60);
  for (const { children } of nodes.filter((node) =>
    (node.children ?? []).some(
      (child) => typeof child !== 'string' && child.type === 'RNSVGSvgView',
    ),
  )) {
    expect(children).toHaveLength(1);
  }
  const holders = nodes.filter(({ children }) =>
    (children ?? []).some((child) => typeof child !== 'string' && child.type === 'RNSVGSvgView'),
  );
  for (const { props } of holders) {
    expect(props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
  }
});

it('changes to the dark colours', async () => {
  await renderUi(<GalleryScreen />);
  const title = () => screen.getByRole('header', { name: 'Galeria' });
  expect(title()).toHaveStyle({ color: tokens.color.light.onHeader.value });
  await userEvent.press(screen.getByRole('radio', { name: /^Escuro/ }));
  expect(title()).toHaveStyle({ color: tokens.color.dark.onHeader.value });
});
