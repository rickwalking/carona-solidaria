import { screen } from '@testing-library/react-native';
import { useEffect } from 'react';
import { ScrollView } from 'react-native';

import { AppText, Screen, ScreenMessage, useScrollToTop } from '@/ui';

import { renderUi } from '../support/ui';

function Said() {
  const toTop = useScrollToTop();
  useEffect(() => toTop(), [toTop]);
  return <AppText>Pronto</AppText>;
}

it('stands above the content, and the page scrolls up to it', async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype as { scrollTo: () => void }, 'scrollTo');
  await renderUi(
    <ScreenMessage value={<Said />}>
      <Screen title="Página" content={<AppText>Texto</AppText>} />
    </ScreenMessage>,
  );
  expect(screen.getByText('Pronto')).toBeOnTheScreen();
  expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
});
