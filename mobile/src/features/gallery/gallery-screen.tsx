import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  AppText,
  Filter,
  Screen,
  space,
  ThemeProvider,
  useTheme,
  type ColorScheme,
  type FilterOption,
} from '@/ui';

import { ActionSections } from './action-sections';
import { DrawingSections } from './drawing-sections';
import { FormSections } from './form-sections';
import { ListSections } from './list-sections';

/** Every component and state of DESIGN.md section 5, in light and dark. */
export function GalleryScreen() {
  const system = useTheme();
  const [scheme, setScheme] = useState<ColorScheme>(system.scheme);
  return (
    <ThemeProvider scheme={scheme} accent={system.colors.you}>
      <GalleryContent scheme={scheme} onScheme={setScheme} />
    </ThemeProvider>
  );
}

interface GalleryContentProps {
  scheme: ColorScheme;
  onScheme: (scheme: ColorScheme) => void;
}

function GalleryContent({ scheme, onScheme }: GalleryContentProps) {
  const { t } = useTranslation('gallery');
  const options: FilterOption<ColorScheme>[] = [
    { value: 'light', label: t('scheme.light') },
    { value: 'dark', label: t('scheme.dark') },
  ];
  return (
    <Screen
      title={t('title')}
      content={
        <View style={{ gap: space.xxl }}>
          <AppText>{t('intro')}</AppText>
          <Filter label={t('scheme.label')} options={options} value={scheme} onChange={onScheme} />
          <DrawingSections />
          <ActionSections />
          <FormSections />
          <ListSections />
        </View>
      }
    />
  );
}
