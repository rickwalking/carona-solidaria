import { Pressable, Text, View } from 'react-native';

import { GalleryScreen } from '@/features/gallery';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { cutTexts, loadUiFirst, renderUi, smallTargets } from '../support/ui';

loadUiFirst(() => renderUi(<GalleryScreen />));

// The checks on every component are only worth something if they can fail.
it.each([
  [<Text key="a" maxFontSizeMultiplier={2} numberOfLines={1} />, 'lines'],
  [<Text key="b" allowFontScaling={false} maxFontSizeMultiplier={2} />, 'scale'],
  [<Text key="c" maxFontSizeMultiplier={1} />, 'scale'],
  [
    <View key="d" style={{ height: 40 }}>
      <Text maxFontSizeMultiplier={2} />
    </View>,
    'height',
  ],
])('finds text that can be cut', async (ui, problem) => {
  const view = await renderUi(ui);
  expect(cutTexts(view.toJSON(), ICON_MAX_SCALE)).toEqual([expect.stringContaining(problem)]);
});

it('finds a short word that is too narrow to touch', async () => {
  const style = { minHeight: 48, alignSelf: 'flex-start' } as const;
  const view = await renderUi(
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="x" style={style} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="y"
        style={[style, { minWidth: 48 }]}
      />
    </>,
  );
  expect(smallTargets(view.toJSON())).toEqual(['x']);
});

it('finds a control that is too small to touch', async () => {
  const view = await renderUi(
    <Pressable accessibilityRole="button" accessibilityLabel="x" style={{ minHeight: 40 }} />,
  );
  expect(smallTargets(view.toJSON())).toEqual(['x']);
});
